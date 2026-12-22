import { createHmac, randomUUID } from "node:crypto";
import { OrderStatus } from "@prisma/client";
import { Worker } from "bullmq";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { env } from "../../src/config/env";
import { prisma } from "../../src/infra/db/prisma";
import { publishOutboxBatch } from "../../src/infra/outbox/relay";
import { dispatchQueue, expiryQueue, queueConnection } from "../../src/infra/queue/queues";
import { redis } from "../../src/infra/redis/client";
import { dispatchOrder, expireOffer } from "../../src/modules/dispatch/service";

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

type SseEvent = { name: string; data: Record<string, unknown> };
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
        stream.events.push({ name: eventName, data: JSON.parse(dataText) as Record<string, unknown> });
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
    const response = await request(app).post("/api/eval/actors").send({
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
