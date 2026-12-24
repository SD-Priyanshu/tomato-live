import { fixtureKey } from "../config/fixture";
import { randomUUID, createHmac } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import type { ActorSet } from "../../scripts/simulation";
import { env } from "../config/env";
import { redis } from "../infra/redis/client";
import { prisma } from "../infra/db/prisma";
import { registerActors, log, origin, type Run } from "./monitor";
import { distanceKm, type Stop } from "./dispatch/routing";

export const scenarios = [
  [
    "nearest",
    "Nearest eligible rider",
    "Two riders share their locations at different distances.",
    "The closer free rider gets the first offer.",
  ],
  [
    "idempotency",
    "Idempotent checkout",
    "Send the same order eight times at once.",
    "Save one order and return its number every time.",
  ],
  [
    "race",
    "Concurrent acceptance",
    "Accept the same offer six times at once.",
    "Exactly one assignment and one active slot.",
  ],
  [
    "full",
    "Capacity exhaustion",
    "Fill a capacity-one rider, then request another pickup.",
    "The second order waits without a reservation.",
  ],
  [
    "empty",
    "No supply",
    "Start with no riders online, then connect one.",
    "A failed search retries and produces an offer.",
  ],
  [
    "offline",
    "Offline threshold",
    "Stop sending location updates for one rider.",
    "The rider becomes offline and receives no offer.",
  ],
  [
    "return",
    "Reconnect a rider",
    "Send a new location after the rider goes offline.",
    "The rider becomes eligible on a retry.",
  ],
  [
    "ignore",
    "Ignored offer",
    "Keep a rider online without accepting.",
    "The offer expires and its reservation is released.",
  ],
  [
    "retry",
    "Reassignment",
    "Let the nearest rider ignore an offer.",
    "The next eligible rider receives the retry.",
  ],
  [
    "late",
    "Late acceptance",
    "Submit the original offer after its deadline.",
    "Reject the late acceptance without assigning the order.",
  ],
  [
    "invalid",
    "Illegal transition",
    "Mark a newly placed order ready without acceptance.",
    "Reject the change and keep the original order status.",
  ],
  ["replay", "Webhook replay", "Send the same signed event twice.", "Mark the order paid just once."],
  [
    "signature",
    "Invalid signature",
    "Sign the event with the wrong key.",
    "Reject the payment and keep the order unpaid.",
  ],
  [
    "tracking",
    "SSE reconnect",
    "Read a snapshot, reconnect and move the assigned rider.",
    "Two snapshots and a changed live ETA.",
  ],
  [
    "batch",
    "Compatible batch",
    "Accept two deliveries on one short route.",
    "Two assignments with pickup before each drop.",
  ],
  [
    "detour",
    "Incompatible destination",
    "Try adding a distant detour to an active delivery.",
    "No second offer while the route is incompatible.",
  ],
  [
    "third",
    "Third order",
    "Give a rider two orders and try to add a third.",
    "Two assignments and no third reservation.",
  ],
  [
    "eta",
    "Remaining-stop ETA",
    "Compare two SSE snapshots to independent route sums.",
    "Both ETAs match the stops through their own drop.",
  ],
  [
    "surge",
    "Local scarcity",
    "Reserve a slot near one rider, then dispatch a nearby order.",
    "Choose the rider with both slots free when nearby demand is high.",
  ],
  [
    "limit",
    env.HOSTED_MODE ? "Location throttling" : "Distributed throttling",
    env.HOSTED_MODE ? "Send 72 location updates." : "Send 72 location updates through two servers.",
    env.HOSTED_MODE ? "The API allows updates after a pause." : "Both servers share a limit and allow new updates after a pause.",
  ],
  [
    "support",
    "Grounded support",
    "Ask about a paid order ready for pickup.",
    "Support matches persisted facts and declares its mode.",
  ],
];
type Actor = { id: string; token: string };
type Item = { id: string; total: number };
type Result = {
  code: number;
  id: string;
  total: number;
  status: string;
  result: string;
  online: boolean;
  mode: string;
  answer: string;
  error?: { code: string };
  offers: { order_id: string; offer_id: string }[];
};
export async function experiment(run: Run) {
  const { scenario: name, config, controller } = run;
  const signal = controller.signal;
  const wait = (ms: number) => pause(ms, undefined, { signal });
  function check(ok: unknown, message: string) {
    log(run, ok ? "CHECK" : "FAIL", message);
    if (!ok) throw new Error("Check failed: " + message);
  }
  async function request(
    path: string,
    actor?: Actor,
    body?: unknown,
    extra: Record<string, string> = {},
    replica = false,
  ) {
    signal.throwIfAborted();
    const start = Date.now();
    const response = await fetch((replica && !env.HOSTED_MODE ? "http://replica:3000" : origin) + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(actor ? { Authorization: "Bearer " + actor.token } : {}),
        ...extra,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    run.latencies.push(Date.now() - start);
    const preview = path === "eval/actors" ? "actor tokens withheld" : response.statusText;
    log(run, "HTTP " + response.status, (replica && !env.HOSTED_MODE ? "Replica: " : "") + path + " " + preview);
    return { ...data, code: response.status } as Result;
  }
  const center = { lat: config.lat, lng: config.lng };
  const shopPoint = { lat: center.lat - 0.002, lng: center.lng - 0.001 };
  const create = async (lat: number, riders: number) => {
    const data = await request(
      "eval/actors",
      undefined,
      { riders, restaurants: 1, customers: 1, near: { ...center, lat }, rider_capacity: config.capacity },
      { "X-Include-Menu": "true", "X-Fixture-Key": fixtureKey },
    );
    if (data.code !== 201) throw new Error("Actor setup failed");
    return data as unknown as ActorSet;
  };
  const actors = await create(center.lat, config.riders);
  await registerActors(run, actors);
  const [first, second] = actors.riders;
  const rider = first!,
    customer = actors.customers[0]!,
    shop = actors.restaurants[0]!;
  const ping = (a: Actor, lat = shopPoint.lat, replica = false) =>
    request("riders/" + a.id + "/location", a, { lat, lng: shopPoint.lng }, {}, replica);
  const profile = () => request("riders/me", rider);
  const offered = async (a: Actor, id: string) => {
    const until = Date.now() + 15000;
    while (Date.now() < until) {
      const response = await request("riders/" + a.id + "/offers", a);
      const offer = response.offers?.find((o) => o.order_id === id);
      if (offer) return offer.offer_id;
      await wait(300);
    }
    throw new Error("No matching live offer within 15 seconds");
  };
  const accept = (a: Actor, offer: string) =>
    request("riders/" + a.id + "/offers/" + offer + "/accept", a, {});
  const place = async (lat = center.lat + 0.003, key: string = randomUUID(), m = shop) => {
    const order = await request(
      "orders",
      customer,
      {
        restaurant_id: m.id,
        items: [{ menu_item_id: m.menu_items[0]!.id, quantity: 1 }],
        delivery_location: { ...center, lat },
      },
      { "Idempotency-Key": key },
    );
    if (order.code !== 201) throw new Error("Creation failed: " + order.code);
    return order;
  };
  const pay = (order: Item, id: string = randomUUID(), invalid = false) => {
    const data = { id, type: "payment.succeeded", data: { order_id: order.id, amount: order.total } };
    const t = Math.floor(Date.now() / 1000);
    const hash = createHmac("sha256", invalid ? "invalid" : env.PAYMENT_WEBHOOK_SECRET)
      .update(t + "." + JSON.stringify(data))
      .digest("hex");
    return request("payments/webhook", undefined, data, { "X-Signature": "t=" + t + ",v1=" + hash });
  };
  const status = (id: string, status: string, a: Actor = shop) =>
    request("orders/" + id + "/status", a, { status });
  const ready = async (lat?: number, m = shop) => {
    const order = await place(lat, randomUUID(), m);
    if (
      (await pay(order)).code !== 200 ||
      (await status(order.id, "ACCEPTED", m)).code !== 200 ||
      (await status(order.id, "READY", m)).code !== 200
    )
      throw new Error("READY workflow failed");
    return order.id;
  };
  const row = (id: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      include: { offers: true, assignment: true, dispatchAttempts: true },
    });
  async function waiting(id: string) {
    for (let i = 0; i < 30; i++) {
      const order = await row(id);
      if (order.dispatchAttempts.some((a) => a.outcome === "NO_ELIGIBLE_RIDER")) {
        check(
          order.status === "READY" && !order.assignment && !order.offers.length,
          "READY retained without assignment or offer",
        );
        return;
      }
      await wait(250);
    }
    throw new Error("No failed dispatch attempt recorded");
  }
  async function stream(id: string, move = false) {
    const control = new AbortController();
    try {
      const response = await fetch(origin + "/api/orders/" + id + "/track", {
        headers: { Authorization: "Bearer " + customer.token },
        signal: AbortSignal.any([signal, control.signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok || !response.body) throw new Error("Tracking returned " + response.status);
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let buffer = "",
        original: number | null = null;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Tracking closed");
        buffer += decoder.decode(chunk.value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const line = frame.match(/^data: (.+)$/m)?.[1];
          if (!line) continue;
          const data = JSON.parse(line);
          if (typeof data.eta_seconds !== "number") continue;
          run.eta.set(id, data.eta_seconds);
          run.streams++;
          log(
            run,
            "SSE",
            id +
              " " +
              frame.split("\n").find((s) => s.startsWith("event:")) +
              " ETA " +
              data.eta_seconds +
              "s",
          );
          if (frame.includes("event: snapshot")) {
            if (!move) return data.eta_seconds as number;
            original = data.eta_seconds;
            await ping(rider, shopPoint.lat + 0.004);
          } else if (original !== null && data.eta_seconds !== original) return data.eta_seconds as number;
        }
      }
    } finally {
      control.abort();
    }
  }
  if (name === "idempotency") {
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 8 }, () => place(center.lat, key)));
    check(
      new Set(results.map((o) => o.id)).size === 1 &&
        (await prisma.order.count({ where: { customerId: customer.id } })) === 1,
      "Eight requests produced one stored ID",
    );
    return;
  }
  if (name === "limit") {
    if (!env.HOSTED_MODE && process.env.CONTROL_REPLICA !== "true") throw new Error("Second local API is required");
    const replies = await Promise.all(
      Array.from({ length: 72 }, (_, i) => ping(rider, center.lat, i % 2 === 0)),
    );
    const n = replies.filter((r) => r.code === 429).length;
    await wait(1300);
    check(
      n >= 9 &&
        n <= 12 &&
        replies.every((r) => [200, 429].includes(r.code)) &&
        (await ping(rider, center.lat, true)).code === 200,
      n + (env.HOSTED_MODE ? " throttled, API recovered" : " throttled, replica recovered"),
    );
    return;
  }
  if (["invalid", "replay", "signature"].includes(name)) {
    const order = await place();
    if (name === "invalid")
      check(
        (await status(order.id, "READY")).code === 409 && (await row(order.id)).status === "PLACED",
        "Skipped transition returned 409 and PLACED persisted",
      );
    if (name === "signature")
      check(
        (await pay(order, randomUUID(), true)).code === 401 &&
          (await row(order.id)).paymentStatus === "PENDING",
        "Invalid signature returned 401 without payment",
      );
    if (name === "replay") {
      const id = randomUUID(),
        a = await pay(order, id),
        b = await pay(order, id);
      check(
        a.result === "processed" &&
          b.result === "already_processed" &&
          (await prisma.paymentEvent.count({ where: { providerEventId: id } })) === 1 &&
          (await prisma.orderEvent.count({ where: { orderId: order.id, eventType: "PAYMENT_PAID" } })) === 1,
        "One payment and one transition persisted",
      );
    }
    return;
  }
  if (name !== "empty") check((await ping(rider)).code === 200, "Initial position acknowledged");
  if (name === "offline" || name === "return") {
    check((await profile()).online, "Rider initially online");
    log(run, "WAIT", "Waiting " + env.RIDER_OFFLINE_SECONDS + "s without heartbeats");
    await wait(env.RIDER_OFFLINE_SECONDS * 1000 + 300);
    check((await profile()).online === false, "Rider became offline");
  }
  if (["empty", "offline", "return"].includes(name)) {
    const id = await ready();
    await waiting(id);
    if (name !== "offline") {
      await ping(rider);
      const offer = await offered(rider, id);
      check(
        (await profile()).online && (await row(id)).offers.some((o) => o.id === offer),
        "Redispatch found the reconnected rider",
      );
    }
    return;
  }
  if (name === "surge") {
    const extra = await create(center.lat + 0.027, 0);
    actors.restaurants.push(...extra.restaurants);
    await ping(rider, shopPoint.lat + 0.011);
    await ping(second!, shopPoint.lat - 0.0114);
    const pressure = await ready(center.lat + 0.025, extra.restaurants[0]!);
    await offered(rider, pressure);
    const id = await ready();
    await offered(second!, id);
    const d = JSON.parse((await redis.get("tomato:dispatch:last")) ?? "null");
    run.decision = d;
    check(
      d?.order_id === id &&
        d.rider_id === second!.id &&
        d.free_slots === 2 &&
        (await row(id)).offers[0]?.riderId === second!.id,
      "Nearer rider had one of two slots reserved and two nearby orders. Selected free alternative: " +
        JSON.stringify(d),
    );
    return;
  }
  if (second) await ping(second, shopPoint.lat + 0.01);
  const id = await ready();
  const offer = await offered(rider, id);
  if (name === "nearest") {
    check((await row(id)).offers[0]?.riderId === rider.id, "Nearest rider received first persisted offer");
    return;
  }
  if (["ignore", "retry", "late"].includes(name)) {
    const expiry = (await row(id)).offers[0]!.expiresAt.getTime();
    log(run, "WAIT", "Offer deadline " + new Date(expiry).toISOString());
    while (Date.now() < expiry) {
      await wait(Math.min(5000, expiry - Date.now()));
      await ping(rider);
      await ping(second!, shopPoint.lat + 0.01);
    }
    if (name === "late") check((await accept(rider, offer)).code === 409, "Expired offer returned 409");
    await offered(second!, id);
    const state = await row(id);
    check(
      state.offers.some((o) => o.id === offer && o.state === "EXPIRED") &&
        !state.assignment &&
        (await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).reservedCount === 0,
      "Original offer expired, original reservation released, alternate offer observed",
    );
    return;
  }
  if (name === "race") {
    const replies = await Promise.all(Array.from({ length: 6 }, () => accept(rider, offer)));
    check(
      replies.every((x) => x.code === 200) &&
        (await prisma.assignment.count({ where: { orderId: id } })) === 1 &&
        (await prisma.rider.findUniqueOrThrow({ where: { id: rider.id } })).activeCount === 1,
      "Six accepts resulted in one active assignment",
    );
    return;
  }
  check((await accept(rider, offer)).code === 200, "Offer accepted");
  await wait(650);
  if (name === "tracking") {
    // The assignment outbox event can arrive after the HTTP acceptance response.
    // Wait for the actual routing metadata before the scenario's one movement.
    const until = Date.now() + 8000;
    while (!(await redis.sismember("tomato:rider-orders:" + rider.id, id)) ||
           !(await redis.hexists("tomato:order-meta:" + id, "restaurant_lat"))) {
      if (Date.now() >= until) throw new Error("Tracking metadata unavailable after assignment");
      await wait(150);
    }
    const initial = await stream(id);
    check(
      (await stream(id, true)) !== initial && run.streams >= 3,
      "Reconnected snapshot and changed ETA observed",
    );
    return;
  }
  if (name === "support") {
    const reply = await request("support/ask", customer, { order_id: id, question: "Where is my order?" });
    check(
      reply.code === 200 &&
        reply.status === (await row(id)).status &&
        ["fallback", "llm"].includes(reply.mode) &&
        !!reply.answer,
      "Support matched READY, mode " + reply.mode,
    );
    return;
  }
  const next = await ready(name === "detour" ? center.lat + 0.2 : center.lat + 0.004);
  if (name === "full" || name === "detour") {
    await waiting(next);
    return;
  }
  check((await accept(rider, await offered(rider, next))).code === 200, "Second offer accepted");
  const plan = await prisma.routePlan.findUniqueOrThrow({ where: { riderId: rider.id } });
  const stops = plan.stops as unknown as Stop[];
  check(
    stops.length === 4 &&
      [id, next].every(
        (key) =>
          stops
            .filter((s) => s.order_id === key)
            .map((s) => s.type)
            .join() === "PICKUP,DROPOFF",
      ),
    "Persisted ordered batch: " + stops.map((s) => s.type + " " + s.order_id.slice(0, 6)).join(" / "),
  );
  if (name === "third") await waiting(await ready());
  if (name === "eta") {
    let current = shopPoint,
      km = 0;
    for (const stop of stops) {
      km += distanceKm(current, stop) + (stop.type === "PICKUP" ? 0.083 : 0);
      current = stop;
      if (stop.type === "DROPOFF") {
        const eta = await stream(stop.order_id);
        check(
          eta === Math.round(km * 225),
          "Measured " + eta + "s vs route sum " + Math.round(km * 225) + "s",
        );
      }
    }
  }
}
