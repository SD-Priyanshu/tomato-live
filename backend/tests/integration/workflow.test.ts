import { createHmac, randomUUID } from "node:crypto";
import { OrderStatus } from "@prisma/client";
import { Worker } from "bullmq";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../../src/app";
import { signToken } from "../../src/middleware/auth";
import { env } from "../../src/config/env";
import { prisma } from "../../src/infra/db/prisma";
import { publishOutboxBatch } from "../../src/infra/outbox/relay";
import { dispatchQueue, expiryQueue, queueConnection } from "../../src/infra/queue/queues";
import { redis, geoKey, seenKey } from "../../src/infra/redis/client";
import { scarcityPenalty, dispatchOrder, expireOffer } from "../../src/modules/dispatch/service";

type ActorSet = {
  customers: Array<{ id: string; token: string }>;
  restaurants: Array<{ id: string; token: string; menu_items: Array<{ id: string }> }>;
  riders: Array<{ id: string; token: string; capacity: number }>;
};

function paymentSignature(
  body: string,
  timestamp = Math.floor(Date.now() / 1000),
  secret = env.PAYMENT_WEBHOOK_SECRET
): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

type SseEvent = { id: string | undefined; name: string; data: Record<string, unknown> };
type SseStream = {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decoder: TextDecoder;
  pending: string;
  events: SseEvent[];
};

async function nextSseEvent(stream: SseStream, name: string, timeoutMs = 5_000): Promise<SseEvent> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frames = stream.pending.split(/\r?\n\r?\n/);
    stream.pending = frames.pop() ?? "";
    for (const frame of frames) {
      const eventName = frame.match(/^event:\s*(.+)$/m)?.[1];
      const dataText = frame.match(/^data:\s*(.+)$/m)?.[1];
      if (eventName && dataText) {
        stream.events.push({ id: frame.match(/^id:\s*(\d+)/m)?.[1], name: eventName, data: JSON.parse(dataText) as Record<string, unknown> });
      }
    }
    const index = stream.events.findIndex((event) => event.name === name);
    if (index >= 0) return stream.events.splice(index, 1)[0]!;
    const remaining = deadline - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for SSE event "${name}"`)), remaining);
    });
    let result: ReadableStreamReadResult<Uint8Array>;
    try {
      result = await Promise.race([stream.reader.read(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (result.done) throw new Error("SSE stream closed before the expected event");
    stream.pending += stream.decoder.decode(result.value, { stream: true });
  }
  throw new Error(`Timed out waiting for SSE event "${name}"`);
}

async function startDispatchWorkers() {
  let relayBusy = false;
  let relayFailure: unknown;
  const dispatchWorker = new Worker("tomato-dispatch", async (job) => {
    await dispatchOrder(String(job.data.order_id));
  }, { connection: queueConnection.duplicate() });
  const expiryWorker = new Worker("tomato-offer-expiry", async (job) => {
    await expireOffer(String(job.data.offer_id));
  }, { connection: queueConnection.duplicate() });
  for (const worker of [dispatchWorker, expiryWorker]) {
    worker.on("failed", (_job, error) => { relayFailure = error; });
  }
  try {
    await Promise.all([dispatchWorker.waitUntilReady(), expiryWorker.waitUntilReady()]);
  } catch (error) {
    await Promise.all([dispatchWorker.close(), expiryWorker.close()]);
    await Promise.all([dispatchQueue.close(), expiryQueue.close(), queueConnection.quit()]);
    throw error;
  }
  const relayTimer = setInterval(() => {
    if (relayBusy) return;
    relayBusy = true;
    void publishOutboxBatch()
      .catch((error: unknown) => { relayFailure = error; })
      .finally(() => { relayBusy = false; });
  }, 50);
  return {
    assertHealthy() {
      if (relayFailure) throw relayFailure;
    },
    async stop() {
      clearInterval(relayTimer);
      while (relayBusy) await new Promise((resolve) => setTimeout(resolve, 10));
      await Promise.all([dispatchWorker.close(), expiryWorker.close()]);
      await Promise.all([dispatchQueue.close(), expiryQueue.close(), queueConnection.quit()]);
    }
  };
}

describe("PostgreSQL and Redis integration", () => {
  let actors: ActorSet;
  const createdIds: string[] = [];

  beforeAll(async () => {
    await prisma.$connect();
    await redis.ping();
    const response = await request(app).post("/api/eval/actors").set("X-Include-Menu", "true").send({
      riders: 2, restaurants: 1, customers: 2,
      near: { lat: 28.6139, lng: 77.209 }, rider_capacity: 1
    });
    expect(response.status).toBe(201);
    actors = response.body as ActorSet;
  });

  afterAll(async () => {
    if (createdIds.length) {
      await prisma.order.deleteMany({ where: { id: { in: createdIds } } });
    }
    if (actors) {
      const [restaurants, riders] = await Promise.all([
        prisma.restaurant.findMany({ where: { id: { in: actors.restaurants.map((item) => item.id) } }, select: { ownerId: true } }),
        prisma.rider.findMany({ where: { id: { in: actors.riders.map((item) => item.id) } }, select: { userId: true } })
      ]);
      const userIds = [
        ...actors.customers.map((item) => item.id),
        ...restaurants.map((item) => item.ownerId),
        ...riders.map((item) => item.userId)
      ];
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  });

  async function createOrder(customer = actors.customers[0]!, key = randomUUID()) {
    const restaurant = actors.restaurants[0]!;
    const response = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${customer.token}`)
      .set("Idempotency-Key", key)
      .send({
        restaurant_id: restaurant.id,
        items: [{ menu_item_id: restaurant.menu_items[0]!.id, quantity: 1 }],
        delivery_location: { lat: 28.615, lng: 77.211 }
      });
    if (response.status === 201) createdIds.push(response.body.id as string);
    return response;
  }

  it("serves role-scoped dashboard data and customer-owned mock payments", async () => {
    const order = await createOrder();
    const restaurants = await request(app).get("/api/restaurants")
      .set("Authorization", `Bearer ${actors.customers[0]!.token}`);
    const customerOrders = await request(app).get("/api/orders")
      .set("Authorization", `Bearer ${actors.customers[0]!.token}`);
    const otherOrders = await request(app).get("/api/orders")
      .set("Authorization", `Bearer ${actors.customers[1]!.token}`);
    expect(restaurants.status).toBe(200);
    expect(restaurants.body.restaurants[0].menu_items.length).toBeGreaterThan(0);
    expect(customerOrders.body.orders.map((item: { id: string }) => item.id)).toContain(order.body.id);
    expect(otherOrders.body.orders.map((item: { id: string }) => item.id)).not.toContain(order.body.id);

    const rider = actors.riders[0]!;
    const profileBeforePing = await request(app).get("/api/riders/me")
      .set("Authorization", `Bearer ${rider.token}`).expect(200);
    expect(profileBeforePing.body.id).toBe(rider.id);
    await request(app).post(`/api/riders/${rider.id}/location`)
      .set("Authorization", `Bearer ${rider.token}`)
      .send({ lat: 28.6139, lng: 77.209 }).expect(200);
    const profileAfterPing = await request(app).get("/api/riders/me")
      .set("Authorization", `Bearer ${rider.token}`).expect(200);
    expect(profileAfterPing.body.online).toBe(true);

    const payment = await request(app).post("/api/payments/mock")
      .set("Authorization", `Bearer ${actors.customers[0]!.token}`)
      .send({ order_id: order.body.id }).expect(200);
    const replay = await request(app).post("/api/payments/mock")
      .set("Authorization", `Bearer ${actors.customers[0]!.token}`)
      .send({ order_id: order.body.id }).expect(200);
    expect(payment.body.mode).toBe("mock");
    expect(payment.body.result).toBe("processed");
    expect(replay.body.result).toBe("already_processed");
    expect(await prisma.paymentEvent.count({ where: { providerEventId: `mock_${order.body.id}` } })).toBe(1);
    const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.body.id } });
    expect(storedOrder.paymentStatus).toBe("PAID");
  });

  it("keeps the mock-payment route disabled in production", async () => {
    const order = await createOrder();
    const previousNodeEnv = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      await request(app).post("/api/payments/mock")
        .set("Authorization", `Bearer ${actors.customers[0]!.token}`)
        .send({ order_id: order.body.id }).expect(404);
      const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.body.id } });
      expect(storedOrder.paymentStatus).toBe("PENDING");
    } finally {
      env.NODE_ENV = previousNodeEnv;
    }
  });

  it("serializes concurrent duplicate order creation and rejects key reuse with another payload", async () => {
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 50 }, () => createOrder(actors.customers[0]!, key)));
    expect(responses.every((response) => response.status === 201)).toBe(true);
    expect(new Set(responses.map((response) => response.body.id)).size).toBe(1);
    const orderId = responses[0]!.body.id as string;
    expect(await prisma.order.count({ where: { id: orderId } })).toBe(1);
    const mismatch = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${actors.customers[0]!.token}`)
      .set("Idempotency-Key", key)
      .send({
        restaurant_id: actors.restaurants[0]!.id,
        items: [{ menu_item_id: actors.restaurants[0]!.menu_items[0]!.id, quantity: 2 }],
        delivery_location: { lat: 28.615, lng: 77.211 }
      });
    expect(mismatch.status).toBe(409);
  });

  it("blocks cross-customer access and rejects illegal state transitions", async () => {
    const order = await createOrder();
    const crossTenant = await request(app).get(`/api/orders/${order.body.id}`)
      .set("Authorization", `Bearer ${actors.customers[1]!.token}`);
    expect(crossTenant.status).toBe(403);
    const unpaidAcceptance = await request(app).post(`/api/orders/${order.body.id}/status`)
      .set("Authorization", `Bearer ${actors.restaurants[0]!.token}`)
      .send({ status: OrderStatus.ACCEPTED });
    expect(unpaidAcceptance.status).toBe(409);
  });

  it("verifies webhook signatures and treats exact payment replay idempotently", async () => {
    const order = await createOrder();
    const body = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: "payment.succeeded",
      data: { order_id: order.body.id, amount: order.body.total }
    });
    const signature = paymentSignature(body);
    const first = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json").set("X-Signature", signature).send(body);
    const replay = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json").set("X-Signature", signature).send(body);
    const forged = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json").set("X-Signature", signature).send(`${body} `);
    const wrongSecret = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", paymentSignature(body, Math.floor(Date.now() / 1000), "incorrect-secret"))
      .send(body);
    const stale = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", paymentSignature(body, Math.floor(Date.now() / 1000) - env.WEBHOOK_TOLERANCE_SECONDS - 1))
      .send(body);
    const malformed = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", `t=${Math.floor(Date.now() / 1000)},v1=${"z".repeat(64)}`)
      .send(body);
    const conflictBody = JSON.stringify({
      ...JSON.parse(body),
      data: { order_id: order.body.id, amount: order.body.total + 1 }
    });
    const conflict = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", paymentSignature(conflictBody))
      .send(conflictBody);
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(forged.status).toBe(401);
    expect(wrongSecret.status).toBe(401);
    expect(stale.status).toBe(401);
    expect(malformed.status).toBe(401);
    expect(conflict.status).toBe(409);
    expect(await prisma.paymentEvent.count({ where: { providerEventId: JSON.parse(body).id } })).toBe(1);
  });

  it("rejects a correctly signed payment event with the wrong amount", async () => {
    const order = await createOrder();
    const body = JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: "payment.succeeded",
      data: { order_id: order.body.id, amount: order.body.total + 1 }
    });
    const response = await request(app).post("/api/payments/webhook")
      .set("Content-Type", "application/json")
      .set("X-Signature", paymentSignature(body))
      .send(body);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("PAYMENT_AMOUNT_MISMATCH");
    const storedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.body.id } });
    expect(storedOrder.paymentStatus).toBe("PENDING");
  });

  it("declares every OpenAPI path variable and rejects coordinates outside Redis GEO", async () => {
    const spec = await request(app).get("/openapi.json").expect(200);
    type Operation = { parameters?: unknown[] };
    type PathItem = Operation & { get?: Operation; post?: Operation };
    for (const [path, item] of Object.entries(spec.body.paths as Record<string, PathItem>)) {
      for (const [, name] of path.matchAll(/\{(\w+)\}/g)) {
        for (const op of [item.get, item.post]) {
          if (!op) continue;
          const params = [...(item.parameters ?? []), ...(op.parameters ?? [])];
          expect(params).toContainEqual(expect.objectContaining({ in: "path", name, required: true }));
        }
      }
    }
    const rider = actors.riders[0]!;
    await request(app).post("/api/riders/" + rider.id + "/location")
      .set("Authorization", "Bearer " + rider.token).send({ lat: 90, lng: 0 }).expect(400);
    await request(app).post("/api/eval/actors").send({
      riders: 1, customers: 1, restaurants: 1, near: { lat: -89, lng: 0 }, rider_capacity: 2
    }).expect(400);
  });

  it("serves docs, strict actor fields and parser errors", async () => {
    await request(app).get("/docs").expect(200).expect(/swagger-ui/);
    const res = await request(app).post("/api/eval/actors").send({
      riders: 1, customers: 1, restaurants: 1, near: {lat: 30, lng: 70}, rider_capacity: 2
    }).expect(201);
    expect(Object.keys(res.body.restaurants[0]).sort()).toEqual(["id","token"]);
    expect(Object.keys(res.body.riders[0]).sort()).toEqual(["capacity","id","token"]);
    expect(Object.keys(res.body.customers[0]).sort()).toEqual(["id","token"]);
    const fixture = res.body as ActorSet;
    const shop = await prisma.restaurant.findUniqueOrThrow({where:{id:fixture.restaurants[0]!.id}});
    const rider = await prisma.rider.findUniqueOrThrow({where:{id:fixture.riders[0]!.id}});
    await prisma.user.deleteMany({where:{id:{in:[fixture.customers[0]!.id,shop.ownerId,rider.userId]}}});
    await request(app).post("/api/orders").type("json").send("{").expect(400);
    await request(app).post("/api/orders").send({ text: "x".repeat(70000) }).expect(413);
    await request(app).post("/api/payments/webhook").send({ text: "x".repeat(70000) }).expect(413);
  });

  it("keeps offline support scoped to the owner and exposes executed tools only to admins", async () => {
    const { body: order } = await createOrder();
    const admin = signToken({ id: randomUUID(), role: "ADMIN" });
    const ask = (token: string, question: string) => request(app).post("/api/support/ask")
      .set("Authorization", "Bearer " + token).set("X-Control-Trace", "1")
      .send({ order_id: order.id, question });
    for (const question of ["Where is my order?", "Why is it late?"]) {
      await ask(actors.customers[1]!.token, question).expect(403);
      const owner = await ask(actors.customers[0]!.token, question).expect(200);
      expect(owner.body).toMatchObject({
        order_id: order.id, mode: "fallback", status: "PLACED", delay_reason: "PAYMENT_PENDING", eta_seconds: null
      });
      expect(owner.body.tools).toBeUndefined();
      const trace = await ask(admin, question).expect(200);
      expect(trace.body.tools).toEqual(question.startsWith("Where")
        ? ["get_order_status", "get_rider_location", "get_order_eta", "classify_delay_reason"]
        : ["classify_delay_reason", "get_order_status", "get_order_eta"]);
    }
    const delays = await request(app).get("/api/ops/delays").set("Authorization", "Bearer " + admin).expect(200);
    expect(delays.body.counts.PAYMENT_PENDING).toBeGreaterThan(0);
  });

  it("grounds provider tool results and rejects invented text and foreign arguments", async () => {
    const order = await createOrder();
    const ask = (i = 0) => request(app).post("/api/support/ask").set("Authorization", "Bearer " + actors.customers[i]!.token)
      .send({ order_id: order.body.id, question: "Where is my order?" });
    const original = { ENABLE_EXTERNAL_LLM: env.ENABLE_EXTERNAL_LLM, LLM_API_KEY: env.LLM_API_KEY, LLM_MODEL: env.LLM_MODEL };
    Object.assign(env, { ENABLE_EXTERNAL_LLM: true, LLM_API_KEY: "mock", LLM_MODEL: "mock" });
    const response = (message: object) => Response.json({ choices: [{ message }] });
    const call = (args: string) => response({ tool_calls: [{ id: "t", type: "function", function: { name: "get_order_status", arguments: args } }] });
    const mock = vi.spyOn(globalThis, "fetch");
    try {
      await ask(1).expect(403);
      expect(mock).not.toHaveBeenCalled();
      const content = "Estimated delivery time: currently unavailable. Your order is placed.";
      mock.mockResolvedValueOnce(call("{}")).mockResolvedValueOnce(response({content}));
      expect((await ask()).body).toMatchObject({mode:"llm",answer:content});
      expect(JSON.parse(String(mock.mock.calls[1]![1]!.body)).messages.at(-1).content).toContain(order.body.id);
      mock.mockResolvedValueOnce(call("{}")).mockResolvedValueOnce(response({content:"Delivered by Bob"}));
      expect((await ask()).body.mode).toBe("fallback");
      mock.mockResolvedValueOnce(call('{"order_id":"other"}'));
      expect((await ask()).body.mode).toBe("fallback");
      mock.mockRejectedValueOnce(new Error("provider unavailable"));
      expect((await ask()).body.mode).toBe("fallback");
    } finally { mock.mockRestore(); Object.assign(env, original); }
  });

  it.skipIf(process.env.ALLOW_LIVE_LLM_TEST !== "true" || !process.env.LIVE_LLM_KEY || !process.env.LIVE_LLM_MODEL)("optional real provider", async () => {
    const order = await createOrder();
    const original = { ENABLE_EXTERNAL_LLM: env.ENABLE_EXTERNAL_LLM, LLM_API_KEY: env.LLM_API_KEY, LLM_MODEL: env.LLM_MODEL };
    try {
      Object.assign(env, { ENABLE_EXTERNAL_LLM: true, LLM_API_KEY: process.env.LIVE_LLM_KEY, LLM_MODEL: process.env.LIVE_LLM_MODEL });
      const result = await request(app).post("/api/support/ask").set("Authorization", "Bearer " + actors.customers[0]!.token)
        .send({ order_id: order.body.id, question: "Where is my order?" });
      expect(result.body.mode).toBe("llm");
    } finally { Object.assign(env, original); }
  });

  it("handles duplicate dispatch, concurrent acceptance, batch capacity and cancellation versus pickup", async () => {
    const rider = actors.riders[0]!;
    const shop = actors.restaurants[0]!;
    const old = env.OFFER_TTL_SECONDS;
    env.OFFER_TTL_SECONDS = 30;
    const action = (id: string, status: string, token = shop.token) => request(app).post("/api/orders/"+id+"/status")
      .set("Authorization","Bearer "+token).send({status, reason:"test"});
    const ready = async () => {
      const {body} = await createOrder();
      await request(app).post("/api/payments/mock").set("Authorization","Bearer "+actors.customers[0]!.token).send({order_id:body.id}).expect(200);
      await action(body.id,"ACCEPTED").expect(200);
      await Promise.all([action(body.id,"READY").expect(200),action(body.id,"READY").expect(200)]);
      expect(await prisma.orderEvent.count({where:{orderId:body.id,eventType:"STATUS_READY"}})).toBe(1);
      return body.id as string;
    };
    await prisma.rider.update({where:{id:rider.id},data:{capacity:2}});
    const ids: string[] = [];
    try {
      await request(app).post("/api/riders/"+rider.id+"/location").set("Authorization","Bearer "+rider.token)
        .send({lat:28.6139,lng:77.209}).expect(200);
      for(let i=0;i<3;i++){
        const id = await ready();
        ids.push(id);
        await Promise.all(Array.from({length:4},()=>dispatchOrder(id)));
        const offers = await prisma.offer.findMany({where:{orderId:id,state:"PENDING"}});
        expect(offers.length).toBe(i===2?0:1);
        if(i===2) break;
        const path="/api/riders/"+rider.id+"/offers/"+offers[0]!.id+"/accept";
        await Promise.all(Array.from({length:5},()=>request(app).post(path).set("Authorization","Bearer "+rider.token).expect(200)));
        expect(await prisma.assignment.count({where:{orderId:id}})).toBe(1);
      }
      const plan=await prisma.routePlan.findUniqueOrThrow({where:{riderId:rider.id}});
      const stops=plan.stops as Array<{order_id:string;type:string}>;
      for(const id of ids.slice(0,2)) expect(stops.filter(s=>s.order_id===id).map(s=>s.type)).toEqual(["PICKUP","DROPOFF"]);
      const support=await request(app).post("/api/support/ask").set("Authorization","Bearer "+actors.customers[0]!.token)
        .send({order_id:ids[0],question:"Why late?"});
      expect(support.body.delay_reason).toBe("NO_DELAY");
      const race=await Promise.all([action(ids[0]!,"CANCELLED"),action(ids[0]!,"PICKED_UP",rider.token)]);
      expect(race.map(r=>r.status).sort()).toEqual([200,409]);
    } finally {
      env.OFFER_TTL_SECONDS=old;
      for(const id of ids) {
        const order=await prisma.order.findUniqueOrThrow({where:{id}});
        if(order.status==="PICKED_UP") await action(id,"DELIVERED",rider.token);
        else await action(id,"CANCELLED");
      }
      await prisma.rider.update({where:{id:rider.id},data:{capacity:1}});
    }
  });

  async function readyFixture() {
    const order = await prisma.order.create({ data: {
      restaurantId: actors.restaurants[0]!.id, customerId: actors.customers[0]!.id,
      total: 500, paymentStatus: "PAID", status: "READY", deliveryLat: 28.615, deliveryLng: 77.211
    } });
    createdIds.push(order.id);
    return order.id;
  }

  async function positionRider(index: number, lat: number) {
    const rider = actors.riders[index]!;
    await request(app).post("/api/riders/" + rider.id + "/location")
      .set("Authorization", "Bearer " + rider.token).send({ lat, lng: 77.208 }).expect(200);
    return rider;
  }

  async function releaseFixtures(ids: string[]) {
    for (const id of ids) {
      await request(app).post("/api/orders/" + id + "/status")
        .set("Authorization", "Bearer " + actors.restaurants[0]!.token)
        .send({ status: "CANCELLED", reason: "test cleanup" }).expect(200);
    }
    const riders = actors.riders.map(r => r.id);
    await redis.zrem(geoKey, ...riders);
    await redis.zrem(seenKey, ...riders);
  }

  it("reserves only the last rider slot when distinct READY orders compete", async () => {
    const ids = await Promise.all([readyFixture(), readyFixture()]);
    const rider = await positionRider(0, 28.612);
    const previous = env.OFFER_TTL_SECONDS;
    env.OFFER_TTL_SECONDS = 30;
    try {
      await Promise.all(ids.map(dispatchOrder));
      const offers = await prisma.offer.findMany({ where: { orderId: { in: ids }, state: "PENDING" } });
      expect(offers).toHaveLength(1);
      expect(offers[0]!.riderId).toBe(rider.id);
      const counters = () => prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
      expect(await counters()).toMatchObject({ capacity: 1, activeCount: 0, reservedCount: 1 });
      await request(app).post("/api/riders/" + rider.id + "/offers/" + offers[0]!.id + "/accept")
        .set("Authorization", "Bearer " + rider.token).expect(200);
      await dispatchOrder(ids.find(id => id !== offers[0]!.orderId)!);
      expect(await counters()).toMatchObject({ activeCount: 1, reservedCount: 0 });
      expect(await prisma.assignment.count({ where: { orderId: { in: ids } } })).toBe(1);
    } finally {
      env.OFFER_TTL_SECONDS = previous;
      await releaseFixtures(ids);
    }
  });

  it("expires once and hands off to the next eligible rider", async () => {
    const id = await readyFixture();
    const first = await positionRider(0, 28.612);
    const second = await positionRider(1, 28.619);
    const previous = env.OFFER_TTL_SECONDS;
    env.OFFER_TTL_SECONDS = 30;
    try {
      await dispatchOrder(id);
      const offer = await prisma.offer.findFirstOrThrow({ where: { orderId: id } });
      expect(offer.riderId).toBe(first.id);
      await prisma.offer.update({ where: { id: offer.id }, data: { expiresAt: new Date(0) } });
      await Promise.all([expireOffer(offer.id), expireOffer(offer.id)]);
      const retries = await prisma.outbox.findMany({ where: {
        type: "DISPATCH_RETRY", payload: { path: ["order_id"], equals: id }
      } });
      expect(retries).toHaveLength(1);
      expect(retries[0]!.payload).toMatchObject({ order_id: id, delay_ms: 0 });
      await dispatchOrder(id);
      const replacement = await prisma.offer.findFirstOrThrow({ where: { orderId: id, state: "PENDING" } });
      expect(replacement.riderId).toBe(second.id);
      await request(app).post("/api/riders/" + first.id + "/offers/" + offer.id + "/accept")
        .set("Authorization", "Bearer " + first.token).expect(409);
      await request(app).post("/api/riders/" + second.id + "/offers/" + replacement.id + "/accept")
        .set("Authorization", "Bearer " + second.token).expect(200);
      expect(await prisma.rider.findUnique({ where: { id: first.id } })).toMatchObject({ reservedCount: 0, activeCount: 0 });
      expect(await prisma.assignment.findUnique({ where: { orderId: id } })).toMatchObject({ riderId: second.id });
    } finally {
      env.OFFER_TTL_SECONDS = previous;
      await releaseFixtures([id]);
    }
  });

  it("replays only missed versions before the SSE snapshot after Last-Event-ID", async () => {
    const { body } = await createOrder();
    const server = app.listen(0, "127.0.0.1");
    const customer = "Bearer " + actors.customers[0]!.token;
    try {
      await new Promise<void>(resolve => server.once("listening", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test port");
      const connect = async (last?: string): Promise<SseStream> => {
        const response = await fetch("http://127.0.0.1:" + address.port + "/api/orders/" + body.id + "/track", {
          headers: { authorization: customer, ...(last ? { "Last-Event-ID": last } : {}) },
          signal: AbortSignal.timeout(8000)
        });
        expect(response.status).toBe(200);
        return { reader: response.body!.getReader(), decoder: new TextDecoder(), pending: "", events: [] };
      };
      await request(app).post("/api/payments/mock").set("Authorization", customer).send({ order_id: body.id }).expect(200);
      const initial = await connect();
      const snapshot = await nextSseEvent(initial, "snapshot");
      await initial.reader.cancel();
      expect(snapshot.id).toBe(String(snapshot.data.version));
      await request(app).post("/api/orders/" + body.id + "/status")
        .set("Authorization", "Bearer " + actors.restaurants[0]!.token).send({ status: "ACCEPTED" }).expect(200);
      const resumed = await connect(snapshot.id);
      const missed = await nextSseEvent(resumed, "status");
      expect(missed.id).toBe(String(Number(snapshot.id) + 1));
      expect(missed.data).toMatchObject({ order_id: body.id, status: "ACCEPTED" });
      expect(resumed.events).toHaveLength(0);
      expect((await nextSseEvent(resumed, "snapshot")).id).toBe(missed.id);
      await resumed.reader.cancel();
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("compares surge on and off, stale riders and a dense GEO index", async () => {
    const [a,b]=[actors.riders[0]!,actors.riders[1]!];
    const restaurantId = actors.restaurants[0]!.id;
    const base = await prisma.restaurant.findUniqueOrThrow({where:{id:restaurantId}});
    const pressure = await request(app).post("/api/eval/actors").send({
      riders:0, restaurants:1, customers:1, near:{lat:base.lat+0.029,lng:base.lng+0.001}, rider_capacity:1
    }).expect(201);
    const extra = pressure.body.restaurants[0].id;
    const place = async (r:typeof a, offset:number) =>
      request(app).post("/api/riders/"+r.id+"/location").set("Authorization","Bearer "+r.token)
        .send({lat:base.lat+offset,lng:base.lng}).expect(200);
    const make = async (shop:string) => {
      const order=await prisma.order.create({data:{restaurantId:shop, customerId:actors.customers[0]!.id,
        total:500,paymentStatus:"PAID",status:"READY",deliveryLat:base.lat,deliveryLng:base.lng}});
      createdIds.push(order.id);
      return order.id;
    };
    const dense = Array.from({length:205},()=>randomUUID());
    const previous = env.ENABLE_SURGE;
    const id = await make(restaurantId);
    const demand = await make(extra);
    try {
      const pipeline = redis.pipeline();
      for(const member of dense) pipeline.geoadd(geoKey,base.lng,base.lat,member);
      await pipeline.exec();
      await place(a,0.011);
      await place(b,-0.0114);
      await redis.zadd(seenKey, Date.now()/1000-60, a.id, Date.now()/1000-60, b.id);
      await dispatchOrder(id);
      expect(await prisma.offer.count({where:{orderId:id}})).toBe(0);
      await place(a,0.011);
      await place(b,-0.0114);
      // A is ~44 m closer but has two waiting orders in 2 km for one slot.
      // B has one order for one slot. A's 100 m penalty reverses the choice.
      expect(scarcityPenalty(2, 1, 0, false)).toBe(0);
      expect(scarcityPenalty(2, 1, 0, true)).toBe(0.1);
      expect(scarcityPenalty(1, 1, 0, true)).toBe(0);
      expect(scarcityPenalty(2, 1, 60000, true)).toBe(0);
      for(const enabled of [false,true]){
        env.ENABLE_SURGE=enabled;
        await dispatchOrder(id);
        const offer=await prisma.offer.findFirstOrThrow({where:{orderId:id,state:"PENDING"}});
        expect(offer.riderId).toBe(enabled?b.id:a.id);
        await prisma.$transaction([
          prisma.offer.update({where:{id:offer.id},data:{state:"REVOKED"}}),
          prisma.rider.update({where:{id:offer.riderId},data:{reservedCount:{decrement:1}}})
        ]);
      }
      expect(scarcityPenalty(20,0,61000,true)).toBe(0);
      expect(scarcityPenalty(20,0,0,true)).toBe(0.5);
    } finally {
      env.ENABLE_SURGE=previous;
      await redis.zrem(geoKey,...dense,a.id,b.id);
      await redis.zrem(seenKey,a.id,b.id);
      await prisma.order.deleteMany({where:{id:{in:[id,demand]}}});
      const owner = await prisma.restaurant.findUniqueOrThrow({where:{id:extra}});
      await prisma.user.deleteMany({where:{id:{in:[owner.ownerId,pressure.body.customers[0].id]}}});
    }
  });

  it("fails readiness on a database or Redis error", async () => {
    const db=vi.spyOn(prisma,"$queryRaw").mockRejectedValueOnce(new Error("database down"));
    try { await request(app).get("/health/ready").expect(503); } finally { db.mockRestore(); }
    const cache=vi.spyOn(redis,"ping").mockRejectedValueOnce(new Error("redis down"));
    try { await request(app).get("/health/ready").expect(503); } finally { cache.mockRestore(); }
  });

  it("enforces capacity and rejects an offer after its deadline before the sweeper runs", async () => {
    const rider = actors.riders[0]!;
    await request(app).post(`/api/riders/${rider.id}/location`)
      .set("Authorization", `Bearer ${rider.token}`)
      .send({ lat: 28.6139, lng: 77.209 }).expect(200);
    const first = await createOrder();
    const firstId = first.body.id as string;
    const eventBody = JSON.stringify({
      id: `evt_${randomUUID()}`, type: "payment.succeeded",
      data: { order_id: firstId, amount: first.body.total }
    });
    await request(app).post("/api/payments/webhook").set("Content-Type", "application/json")
      .set("X-Signature", paymentSignature(eventBody)).send(eventBody).expect(200);
    await request(app).post(`/api/orders/${firstId}/status`)
      .set("Authorization", `Bearer ${actors.restaurants[0]!.token}`).send({ status: "ACCEPTED" }).expect(200);
    await request(app).post(`/api/orders/${firstId}/status`)
      .set("Authorization", `Bearer ${actors.restaurants[0]!.token}`).send({ status: "READY" }).expect(200);
    await Promise.all([dispatchOrder(firstId), dispatchOrder(firstId)]);
    const offer = await prisma.offer.findFirst({ where: { orderId: firstId, state: "PENDING" } });
    expect(offer).toBeTruthy();
    if (!offer) throw new Error("Dispatch did not create an offer for a fresh rider");
    const second = await createOrder();
    const secondId = second.body.id as string;
    const secondPayment = JSON.stringify({
      id: `evt_${randomUUID()}`, type: "payment.succeeded",
      data: { order_id: secondId, amount: second.body.total }
    });
    await request(app).post("/api/payments/webhook").set("Content-Type", "application/json")
      .set("X-Signature", paymentSignature(secondPayment)).send(secondPayment).expect(200);
    await request(app).post(`/api/orders/${secondId}/status`)
      .set("Authorization", `Bearer ${actors.restaurants[0]!.token}`).send({ status: "ACCEPTED" }).expect(200);
    await request(app).post(`/api/orders/${secondId}/status`)
      .set("Authorization", `Bearer ${actors.restaurants[0]!.token}`).send({ status: "READY" }).expect(200);
    await dispatchOrder(secondId);
    expect(await prisma.offer.count({ where: { orderId: secondId, state: "PENDING" } })).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const lateAccept = await request(app).post(`/api/riders/${rider.id}/offers/${offer.id}/accept`)
      .set("Authorization", `Bearer ${rider.token}`);
    expect(lateAccept.status).toBe(409);
    expect(await prisma.dispatchAttempt.count({
      where: { orderId: firstId, riderId: rider.id, outcome: "TIMED_OUT" }
    })).toBe(1);
    const riderRow = await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } });
    expect(riderRow.activeCount + riderRow.reservedCount).toBeLessThanOrEqual(riderRow.capacity);
    expect(riderRow.reservedCount).toBe(0);
  });

  it("requires authentication and confines SSE tracking to the customer", async () => {
    const order = await createOrder();
    await request(app).get(`/api/orders/${order.body.id}/track`).expect(401);
    const unauthorized = await request(app).get(`/api/orders/${order.body.id}/track`)
      .set("Authorization", `Bearer ${actors.customers[1]!.token}`);
    expect(unauthorized.status).toBe(403);
  });

  it("sends a scoped SSE snapshot to the owning customer", async () => {
    const order = await createOrder();
    const server = app.listen(0);
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Could not start test HTTP listener");
      const controller = new AbortController();
      const response = await fetch(`http://127.0.0.1:${address.port}/api/orders/${order.body.id}/track`, {
        headers: { authorization: `Bearer ${actors.customers[0]!.token}` },
        signal: controller.signal
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("SSE response has no readable body");
      const firstChunk = await reader.read();
      expect(new TextDecoder().decode(firstChunk.value)).toContain("event: snapshot");
      controller.abort();
      await reader.cancel().catch(() => undefined);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("completes an API-driven order through asynchronous dispatch, SSE/ETA, delivery, and capacity release", async () => {
    const customer = actors.customers[0]!;
    const restaurant = actors.restaurants[0]!;
    const rider = actors.riders[0]!;
    const orderResponse = await createOrder(customer);
    const orderId = orderResponse.body.id as string;
    const mockPayment = await request(app).post("/api/payments/mock")
      .set("Authorization", `Bearer ${customer.token}`)
      .send({ order_id: orderId }).expect(200);
    expect(mockPayment.body.result).toBe("processed");

    await request(app).post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "ACCEPTED" }).expect(200);
    await request(app).post(`/api/orders/${orderId}/status`)
      .set("Authorization", `Bearer ${restaurant.token}`)
      .send({ status: "READY" }).expect(200);

    const otherReadyOrders = await prisma.order.findMany({
      where: { id: { not: orderId }, status: OrderStatus.READY, assignedRiderId: null },
      select: { id: true }
    });
    for (const staleOrder of otherReadyOrders) {
      await request(app).post(`/api/orders/${staleOrder.id}/status`)
        .set("Authorization", `Bearer ${restaurant.token}`)
        .send({ status: "CANCELLED", reason: "Isolating the asynchronous lifecycle test" })
        .expect(200);
    }

    const initialLocation = { lat: 28.6189, lng: 77.209 };
    await request(app).post(`/api/riders/${rider.id}/location`)
      .set("Authorization", `Bearer ${rider.token}`)
      .send({ ...initialLocation, timestamp: Date.now() }).expect(200);

    const previousOfferTtl = env.OFFER_TTL_SECONDS;
    env.OFFER_TTL_SECONDS = 10;
    const worker = await startDispatchWorkers();
    let server: ReturnType<typeof app.listen> | undefined;
    let controller: AbortController | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const deadline = Date.now() + 15_000;
      let offer: { offer_id: string; order_id: string } | undefined;
      while (Date.now() < deadline && !offer) {
        worker.assertHealthy();
        const offers = await request(app).get(`/api/riders/${rider.id}/offers`)
          .set("Authorization", `Bearer ${rider.token}`).expect(200);
        offer = (offers.body.offers as Array<{ offer_id: string; order_id: string }>)
          .find((item) => item.order_id === orderId);
        if (!offer) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (!offer) throw new Error("Asynchronous dispatch did not generate an offer");

      await request(app).post(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`)
        .set("Authorization", `Bearer ${rider.token}`).expect(200);
      const mappingDeadline = Date.now() + 5_000;
      while (Date.now() < mappingDeadline && !(await redis.sismember(`tomato:rider-orders:${rider.id}`, orderId))) {
        worker.assertHealthy();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await redis.sismember(`tomato:rider-orders:${rider.id}`, orderId)).toBe(1);

      server = app.listen(0);
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Could not start tracking HTTP listener");
      controller = new AbortController();
      const trackResponse = await fetch(`http://127.0.0.1:${address.port}/api/orders/${orderId}/track`, {
        headers: { authorization: `Bearer ${customer.token}` },
        signal: controller.signal
      });
      expect(trackResponse.status).toBe(200);
      reader = trackResponse.body?.getReader();
      if (!reader) throw new Error("SSE response has no readable body");
      const stream: SseStream = { reader, decoder: new TextDecoder(), pending: "", events: [] };
      const snapshot = await nextSseEvent(stream, "snapshot");
      expect(snapshot.data.status).toBe("READY");
      expect(snapshot.data.rider_id).toBe(rider.id);
      expect(typeof snapshot.data.eta_seconds).toBe("number");

      const pickupApproach = { lat: 28.6141, lng: 77.209 };
      await request(app).post(`/api/riders/${rider.id}/location`)
        .set("Authorization", `Bearer ${rider.token}`)
        .send({ ...pickupApproach, timestamp: Date.now() }).expect(200);
      const locationEvent = await nextSseEvent(stream, "rider_location");
      const pickupEtaEvent = await nextSseEvent(stream, "eta");
      expect(locationEvent.data.lat).toBeCloseTo(pickupApproach.lat, 4);
      expect(typeof pickupEtaEvent.data.eta_seconds).toBe("number");
      expect(pickupEtaEvent.data.eta_seconds as number).toBeLessThan(snapshot.data.eta_seconds as number);

      await request(app).post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${rider.token}`)
        .send({ status: "PICKED_UP" }).expect(200);
      const pickedUp = await nextSseEvent(stream, "status");
      expect(pickedUp.data.status).toBe("PICKED_UP");

      const deliveryApproach = { lat: 28.615, lng: 77.211 };
      await request(app).post(`/api/riders/${rider.id}/location`)
        .set("Authorization", `Bearer ${rider.token}`)
        .send({ ...deliveryApproach, timestamp: Date.now() }).expect(200);
      await nextSseEvent(stream, "rider_location");
      const deliveryEtaEvent = await nextSseEvent(stream, "eta");
      expect(typeof deliveryEtaEvent.data.eta_seconds).toBe("number");

      await request(app).post(`/api/orders/${orderId}/status`)
        .set("Authorization", `Bearer ${rider.token}`)
        .send({ status: "DELIVERED" }).expect(200);
      const delivered = await nextSseEvent(stream, "delivered");
      expect(delivered.data.status).toBe("DELIVERED");
      const riderProfile = await request(app).get("/api/riders/me")
        .set("Authorization", `Bearer ${rider.token}`).expect(200);
      expect(riderProfile.body.active_count).toBe(0);
      expect(riderProfile.body.reserved_count).toBe(0);
      const storedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: orderId }, include: { assignment: true }
      });
      expect(storedOrder.status).toBe(OrderStatus.DELIVERED);
      expect(storedOrder.assignment?.releasedAt).toBeTruthy();
    } finally {
      controller?.abort();
      await reader?.cancel().catch(() => undefined);
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      await worker.stop();
      env.OFFER_TTL_SECONDS = previousOfferTtl;
    }
  });
});
