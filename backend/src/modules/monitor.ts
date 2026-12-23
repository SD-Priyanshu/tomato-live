import { remainingEta } from "./dispatch/routing";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { env } from "../config/env";
import { prisma } from "../infra/db/prisma";
import { redis, metadataKey, seenKey } from "../infra/redis/client";
import { dispatchQueue, expiryQueue } from "../infra/queue/queues";
import type { ActorSet } from "../../scripts/simulation";

const count = (max: number) => z.number().int().min(1).max(max);
export const settings = z
  .object({
    riders: count(100),
    customers: count(100),
    restaurants: count(20),
    orders: count(1000),
    capacity: count(10),
    duration: count(600),
    rate: z.number().min(0.01).max(10),
    lat: z.number().min(-84).max(84),
    lng: z.number().min(-179).max(179),
    offline: z.number().int().min(0).max(100),
    ignore: z.number().int().min(0).max(100),
  })
  .strict()
  .superRefine((s, ctx) => {
    if (s.offline + s.ignore > 100)
      ctx.addIssue({ code: "custom", message: "Offline and ignored percentages must total at most 100" });
    if (s.orders / s.rate > s.duration + 0.001)
      ctx.addIssue({ code: "custom", message: "Increase duration or rate to fit all orders" });
    if (Math.ceil(s.orders / s.customers) * 1.05 > 115 + (1.8 * s.orders) / s.rate)
      ctx.addIssue({ code: "custom", message: "Increase customers or reduce rate to avoid the order limit" });
  });
export type Config = z.infer<typeof settings>;
export const origin = "http://127.0.0.1:" + env.PORT;
export type Entry = { at: number; kind: string; message: string };
export const log = (r: Run, kind: string, message: string) => {
  r.feed.push({ at: Date.now(), kind, message });
  if (r.feed.length > 600) r.feed.shift();
};
export async function registerActors(run: Run, actors: ActorSet) {
  run.actors = actors;
  await redis.set(
    "tomato:control:actors",
    JSON.stringify({
      riders: actors.riders.map((a) => a.id),
      customers: actors.customers.map((a) => a.id),
    }),
    "EX",
    1800,
  );
}
export function newRun(config: Config, scenario: string) {
  return {
    id: randomUUID() as string,
    config,
    scenario,
    started: Date.now(),
    injected: 0,
    ended: 0,
    state: "RUNNING",
    controller: new AbortController(),
    actors: null as ActorSet | null,
    feed: [] as Entry[],
    latencies: [] as number[],
    errors: 0,
    heartbeat: new Map<string, number>(),
    eta: new Map<string, number | null>(),
    streams: 0,
    routes: new Map<string, unknown>(),
    decision: null as null | Record<string, unknown>,
    failures: new Set<string>(),
    evidence: "",
  };
}
export type Run = ReturnType<typeof newRun> & { sample: Snapshot };
export type Snapshot = Awaited<ReturnType<typeof measure>>;
function percentiles(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const p = (n: number) => sorted[Math.ceil(sorted.length * n) - 1] ?? null;
  return { p50: p(0.5), p95: p(0.95), p99: p(0.99) };
}
export async function measure(run: ReturnType<typeof newRun>) {
  const actors = run.actors;
  if (!actors) return null;
  const ids = actors.riders.map((r) => r.id);
  const customers = actors.customers.map((c) => c.id);
  const [orders, riders, shops, assignments] = await prisma.$transaction(
    [
      prisma.order.findMany({
        where: { customerId: { in: customers } },
        orderBy: { createdAt: "asc" },
        include: {
          events: {
            orderBy: { version: "asc" },
            select: { eventType: true, createdAt: true, version: true },
          },
          offers: { orderBy: { createdAt: "asc" } },
          dispatchAttempts: { orderBy: { attemptedAt: "asc" } },
          assignment: true,
        },
      }),
      prisma.rider.findMany({ where: { id: { in: ids } }, include: { routePlan: true } }),
      prisma.restaurant.findMany({
        where: { id: { in: actors.restaurants.map((m) => m.id) } },
        select: { id: true, name: true, lat: true, lng: true },
      }),
      prisma.assignment.findMany({ where: { order: { customerId: { in: customers } } } }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  const [seen, points, last, failedDispatch, failedExpiry] = await Promise.all([
    redis.zmscore(seenKey, ...ids),
    redis.hmget(metadataKey, ...ids.flatMap((id) => [id + ":lat", id + ":lng"])),
    redis.get("tomato:dispatch:last"),
    dispatchQueue.getFailed(0, 499),
    expiryQueue.getFailed(0, 499),
  ]);
  const byOrder = new Set(orders.map((o) => o.id)),
    offers = orders.flatMap((o) => o.offers),
    offerIds = new Set(offers.map((o) => o.id));
  for (const j of [...failedDispatch, ...failedExpiry])
    if (byOrder.has(j.data.order_id) || offerIds.has(j.data.offer_id))
      run.failures.add(j.queueName + ":" + j.id);
  if (last) {
    const data = JSON.parse(last);
    if (byOrder.has(data.order_id)) run.decision = data;
  }
  const now = run.ended || Date.now();
  const fleet = ids.map((id, i) => {
    const row = riders.find((r) => r.id === id)!;
    const activeOrders = assignments.filter((a) => a.riderId === id && !a.releasedAt).map((a) => a.orderId);
    const reserved = offers.filter((o) => o.riderId === id && o.state === "PENDING").length;
    if (seen[i]) run.heartbeat.set(id, Number(seen[i]) * 1000);
    const heartbeat = run.heartbeat.get(id) ?? null;
    const online = !!seen[i] && now - Number(seen[i]) * 1000 < env.RIDER_OFFLINE_SECONDS * 1000;
    const limit = Math.min(row.capacity, env.ENABLE_BATCHING ? 2 : 1);
    const free = Math.max(0, limit - row.activeCount - row.reservedCount);
    return {
      id,
      heartbeat,
      online,
      capacity: row.capacity,
      limit,
      free: online ? free : 0,
      active: row.activeCount,
      reserved: row.reservedCount,
      activeOrders,
      route: Array.isArray(row.routePlan?.stops) ? row.routePlan.stops : [],
      mismatch: activeOrders.length !== row.activeCount || reserved !== row.reservedCount,
      violation: row.activeCount + row.reservedCount > limit || row.activeCount < 0 || row.reservedCount < 0,
      state: !online
        ? "offline"
        : !free
          ? "full"
          : row.activeCount
            ? "assigned"
            : reserved
              ? "reserved"
              : "available",
      point: points[2 * i] != null ? { lat: Number(points[2 * i]), lng: Number(points[2 * i + 1]) } : null,
    };
  });
  const events = orders.flatMap((o) => o.events);
  const count = (name: string) => events.filter((e) => e.eventType === name).length;
  const ready = orders.flatMap((o) => {
    const t = o.events.find((e) => e.eventType === "STATUS_READY");
    return t && o.offers[0] ? [o.offers[0].createdAt.getTime() - t.createdAt.getTime()] : [];
  });
  const first = orders[0]?.createdAt.getTime(),
    lastDelivery = Math.max(
      0,
      ...events.filter((e) => e.eventType === "STATUS_DELIVERED").map((e) => e.createdAt.getTime()),
    );
  const delivered = count("STATUS_DELIVERED"),
    cancelled = count("STATUS_CANCELLED");
  const online = fleet.filter((r) => r.online).length;
  const metrics = {
    created: orders.length,
    paid: count("PAYMENT_PAID"),
    ready: count("STATUS_READY"),
    assigned: assignments.length,
    picked: count("STATUS_PICKED_UP"),
    delivered,
    cancelled,
    pending: orders.length - delivered - cancelled,
    errors: run.errors,
    online,
    offline: fleet.length - online,
    available: fleet.reduce((n, r) => n + r.free, 0),
    reserved: fleet.reduce((n, r) => n + r.reserved, 0),
    active: fleet.reduce((n, r) => n + r.active, 0),
    offers: offers.length,
    accepted: offers.filter((o) => o.state === "ACCEPTED").length,
    expired: offers.filter((o) => o.state === "EXPIRED").length,
    dispatch: percentiles(ready),
    api: percentiles(run.latencies),
    requests: run.latencies.length,
    duplicates: assignments.length - new Set(assignments.map((a) => a.orderId)).size,
    violations: fleet.filter((r) => r.violation).length,
    mismatches: fleet.filter((r) => r.mismatch).length,
    failedJobs: run.failures.size,
    elapsed: now - run.started,
    injection: (run.injected || now) - run.started,
    drain: run.injected ? now - run.injected : 0,
    fulfillment: first && lastDelivery ? lastDelivery - first : null,
    throughput: first && lastDelivery > first ? (delivered * 1000) / (lastDelivery - first) : null,
  };
  return {
    metrics,
    fleet,
    shops,
    orders: orders.map((o) => {
      const rider = fleet.find((r) => r.id === o.assignedRiderId);
      let eta = run.eta.get(o.id) ?? null;
      if (o.status === "DELIVERED") eta = 0;
      else if (!rider?.online || o.status === "CANCELLED") eta = null;
      else if (rider.point && rider.route.length) eta = remainingEta(rider.point, o.id, rider.route, 0);
      return { ...o, eta, route: run.routes.get(o.id) ?? rider?.route ?? [] };
    }),
  };
}
