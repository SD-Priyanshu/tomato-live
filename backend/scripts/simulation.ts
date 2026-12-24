import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { fixtureKey } from "../src/config/fixture";
import { sendMockPayment } from "./mock-payment";

export type ActorSet = {
  riders: Array<{ id: string; token: string; capacity: number }>;
  restaurants: Array<{ id: string; token: string; menu_items: Array<{ id: string; price_minor: number }> }>;
  customers: Array<{ id: string; token: string }>;
};
type SimOrder = { id: string; total: number; delivery: { lat: number; lng: number } };

export type SimulationOptions = {
  baseUrl: string;
  allMoving: boolean;
  seed: number;
  riders: number;
  orders: number;
  duration: number;
  restaurants: number;
  customers: number;
  capacity: number;
  speed: number;
  center: { lat: number; lng: number };
  offline?: number;
  ignore?: number;
  signal: AbortSignal;
  onActors?: (actors: ActorSet) => Promise<void>;
  onAssignment?: (riderId: string) => Promise<void>;
  onInjection?: () => void;
  onRequest?: (path: string, status: number, elapsed: number) => void;
  onStream?: (id: string, name: string, data: Record<string, unknown>) => void;
  onError?: (reason: string) => void;
};

export async function runSimulation(config: SimulationOptions) {
  const {
    baseUrl,
    allMoving,
    seed,
    riders: targetRiders,
    orders: targetOrders,
    duration: durationSeconds,
    speed,
    center,
  } = config;
  const runOrders = new Set<string>();
  const metrics = {
    created: 0,
    paid: 0,
    ready: 0,
    offered: 0,
    assigned: 0,
    delivered: 0,
    expired: null as number | null,
    pending: 0,
    errors: 0,
    sse_samples: 0,
    sse_deliveries: 0,
    sse_latency_ms: [] as number[],
    latenciesMs: [] as number[],
  };
  const random = (() => {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  })();
  const orderLocations = new Map<string, SimOrder>();
  const acceptanceMs: number[] = [];
  const seenOffers = new Set<string>();
  const sseControllers = new Set<AbortController>();
  const sseTasks: Promise<void>[] = [];
  let active = true;

  async function call<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (init.body) headers.set("Content-Type", "application/json");
    const before = Date.now();
    const response = await fetch(new URL(path, baseUrl), {
      ...init,
      headers,
      signal: AbortSignal.timeout(12000),
    });
    config.onRequest?.(path, response.status, Date.now() - before);
    const text = await response.text();
    let payload: unknown = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error(`Invalid JSON from ${path} (${response.status})`);
      }
    }
    if (!response.ok) throw new Error(`${path} failed (${response.status}): ${text.slice(0, 300)}`);
    return payload as T;
  }

  const delay = async (ms: number) => {
    const until = Date.now() + ms;
    while (active && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, until - Date.now())));
  };
  const stop = () => {
    active = false;
    for (const controller of sseControllers) controller.abort();
  };
  config.signal.addEventListener("abort", stop, { once: true });

  async function sampleSse(orderId: string, customerToken: string): Promise<void> {
    const controller = new AbortController();
    const started = Date.now();
    sseControllers.add(controller);
    try {
      const response = await fetch(new URL(`/api/orders/${orderId}/track`, baseUrl), {
        headers: { Authorization: `Bearer ${customerToken}` },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) throw new Error(`Tracking stream failed (${response.status})`);
      metrics.sse_samples++;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (active) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
        const frames = text.split(/\r?\n\r?\n/);
        text = frames.pop() ?? "";
        for (const frame of frames) {
          const name = frame.match(/^event: (.+)$/m)?.[1];
          const data = frame.match(/^data: (.+)$/m)?.[1];
          if (name && data) config.onStream?.(orderId, name, JSON.parse(data));
        }
        if (frames.some((frame) => frame.includes("event: delivered"))) {
          metrics.sse_deliveries++;
          metrics.sse_latency_ms.push(Date.now() - started);
          break;
        }
        if (text.length > 16_384) text = text.slice(-4096);
      }
      await reader.cancel();
    } catch (error) {
      if (!controller.signal.aborted) {
        metrics.errors++;
        config.onError?.(error instanceof Error ? error.message.slice(0, 140) : "Workflow failed");
        console.warn("SSE sample failed", error instanceof Error ? error.message : error);
      }
    } finally {
      controller.abort();
      sseControllers.delete(controller);
    }
  }

  async function startRider(rider: ActorSet["riders"][number], index: number): Promise<void> {
    const ignored =
      config.ignore === undefined
        ? !allMoving && index % 10 === 0
        : index >= targetRiders - Math.round((config.ignore * targetRiders) / 100);
    const offline =
      config.offline === undefined
        ? !allMoving && index % 13 === 0
        : index < Math.round((config.offline * targetRiders) / 100);
    while (active) {
      const cycle = Date.now();
      try {
        if (!offline) {
          await call(`/api/riders/${rider.id}/location`, rider.token, {
            method: "POST",
            body: JSON.stringify({
              lat: center.lat + (random() - 0.5) * 0.01,
              lng: center.lng + (random() - 0.5) * 0.01,
            }),
          });
          if (!ignored) {
            const response = await call<{ offers: Array<{ offer_id: string; order_id: string }> }>(
              `/api/riders/${rider.id}/offers`,
              rider.token,
            );
            for (const offer of response.offers) {
              if (!seenOffers.has(offer.offer_id)) {
                seenOffers.add(offer.offer_id);
                metrics.offered++;
              }
              const order = orderLocations.get(offer.order_id);
              if (!order || !active) continue;
              const started = Date.now();
              try {
                await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, rider.token, {
                  method: "POST",
                });
                metrics.assigned++;
                acceptanceMs.push(Date.now() - started);
                if (config.onAssignment) await config.onAssignment(rider.id);
                if (config.onActors) await delay(400);
                await call(`/api/orders/${order.id}/status`, rider.token, {
                  method: "POST",
                  body: JSON.stringify({ status: "PICKED_UP" }),
                });
                await call(`/api/riders/${rider.id}/location`, rider.token, {
                  method: "POST",
                  body: JSON.stringify(order.delivery),
                });
                if (config.onActors) await delay(400);
                await call(`/api/orders/${order.id}/status`, rider.token, {
                  method: "POST",
                  body: JSON.stringify({ status: "DELIVERED" }),
                });
                metrics.delivered++;
                orderLocations.delete(order.id);
              } catch (error) {
                metrics.errors++;
                config.onError?.(error instanceof Error ? error.message.slice(0, 140) : "Workflow failed");
                console.warn(
                  "Rider workflow did not complete",
                  error instanceof Error ? error.message : error,
                );
              }
            }
          }
        }
      } catch (error) {
        metrics.errors++;
        config.onError?.(error instanceof Error ? error.message.slice(0, 140) : "Workflow failed");
        console.warn("Rider simulator request failed", error instanceof Error ? error.message : error);
      }
      await delay(
        config.onActors
          ? Math.max(0, 5000 - (Date.now() - cycle))
          : (5_000 + Math.floor(random() * 1_000)) / speed,
      );
    }
  }

  async function createReadyOrder(actors: ActorSet, index: number): Promise<void> {
    const restaurant = actors.restaurants[index % actors.restaurants.length]!;
    const customer = actors.customers[index % actors.customers.length]!;
    const item = restaurant.menu_items[0]!;
    const key = `simulation-${seed}-${index}-${randomUUID()}`;
    const delivery = {
      lat: center.lat + (random() - 0.5) * 0.03,
      lng: center.lng + (random() - 0.5) * 0.03,
    };
    const started = Date.now();
    try {
      const body = {
        restaurant_id: restaurant.id,
        items: [{ menu_item_id: item.id, quantity: 1 }],
        delivery_location: delivery,
      };
      const result = await call<{ id: string; total: number }>("/api/orders", customer.token, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(body),
      });
      runOrders.add(result.id);
      metrics.created++;
      const order: SimOrder = { id: result.id, total: result.total, delivery };
      orderLocations.set(order.id, order);
      const paymentStart = Date.now();
      await sendMockPayment(baseUrl, order.id, result.total);
      config.onRequest?.("/api/payments/webhook", 200, Date.now() - paymentStart);
      metrics.paid++;
      await call(`/api/orders/${order.id}/status`, restaurant.token, {
        method: "POST",
        body: JSON.stringify({ status: "ACCEPTED" }),
      });
      await call(`/api/orders/${order.id}/status`, restaurant.token, {
        method: "POST",
        body: JSON.stringify({ status: "READY" }),
      });
      metrics.ready++;
      metrics.latenciesMs.push(Date.now() - started);
      if (index === 0) sseTasks.push(sampleSse(order.id, customer.token));
      if (index % 25 === 0) {
        const replay = await call<{ id: string }>("/api/orders", customer.token, {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify(body),
        });
        if (replay.id !== order.id) throw new Error("Idempotent replay returned a different order");
      }
    } catch (error) {
      metrics.errors++;
      config.onError?.(error instanceof Error ? error.message.slice(0, 140) : "Workflow failed");
      console.warn("Order simulator request failed", error instanceof Error ? error.message : error);
    }
  }

  async function checkDatabaseInvariants(riders: ActorSet["riders"]) {
    if (!process.env.DATABASE_URL)
      return { checked: false, reason: "DATABASE_URL not configured for read-only checks" };
    const db = new PrismaClient();
    try {
      const riderIds = riders.map((r) => r.id);
      const ids = [...runOrders];
      const [capacity, counters, expired, offers, assignments, ready] = await Promise.all([
        db.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count FROM riders
      WHERE id::text = ANY(${riderIds}::text[]) AND (active_count + reserved_count > capacity OR active_count < 0 OR reserved_count < 0)
      `,
        db.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count FROM riders r
      WHERE r.id::text = ANY(${riderIds}::text[]) AND (r.active_count <> (
        SELECT COUNT(*) FROM assignments a WHERE a.rider_id = r.id AND a.released_at IS NULL
      ) OR r.reserved_count <> (
        SELECT COUNT(*) FROM offers o WHERE o.rider_id = r.id AND o.state = 'PENDING'
      ))
      `,
        db.offer.count({ where: { state: "EXPIRED", orderId: { in: ids } } }),
        db.offer.findMany({ where: { orderId: { in: ids } }, orderBy: { createdAt: "asc" } }),
        db.assignment.findMany({ where: { orderId: { in: ids } } }),
        db.orderEvent.findMany({ where: { orderId: { in: ids }, eventType: "STATUS_READY" } }),
      ]);
      if (ready.length !== metrics.ready || assignments.length !== metrics.assigned) {
        throw new Error("Run counts do not match PostgreSQL. Check DATABASE_URL and assignment outcomes.");
      }
      const latencies = ready
        .flatMap((event) => {
          const first = offers.find((o) => o.orderId === event.orderId);
          return first ? [first.createdAt.getTime() - event.createdAt.getTime()] : [];
        })
        .sort((a, b) => a - b);
      return {
        checked: true,
        offers_generated: offers.length,
        dispatch_p95_ms: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
        duplicate_assignments: assignments.length - new Set(assignments.map((a) => a.orderId)).size,
        assignments: assignments.length,
        capacity_violations: Number(capacity[0]?.count ?? 0n),
        counter_mismatches: Number(counters[0]?.count ?? 0n),
        expired_offers: expired,
      };
    } finally {
      await db.$disconnect();
    }
  }

  if (!Number.isInteger(targetRiders) || targetRiders < 1 || targetRiders > 100)
    throw new Error("RIDERS must be 1..100");
  if (!Number.isInteger(targetOrders) || targetOrders < 1 || targetOrders > 1000)
    throw new Error("ORDERS must be 1..1000");
  if (!Number.isFinite(speed) || speed <= 0) throw new Error("SPEED must be greater than zero");
  const actors = await call<ActorSet>("/api/eval/actors", undefined, {
    method: "POST",
    headers: { "X-Include-Menu": "true", ...(config.onActors ? { "X-Fixture-Key": fixtureKey } : {}) },
    body: JSON.stringify({
      riders: targetRiders,
      restaurants: config.restaurants,
      customers: config.customers,
      near: center,
      rider_capacity: config.capacity,
    }),
  });
  await config.onActors?.(actors);
  const riderTasks = actors.riders.map((rider, index) => startRider(rider, index));
  const startedAt = Date.now();
  const intervalMs = (durationSeconds * 1000) / targetOrders;
  for (let index = 0; active && index < targetOrders; index++) {
    const targetTime = startedAt + intervalMs * index;
    if (Date.now() < targetTime) await delay(targetTime - Date.now());
    if (active) await createReadyOrder(actors, index);
  }
  const creationMs = Date.now() - startedAt;
  config.onInjection?.();
  const end = Date.now() + ((Number(process.env.OFFER_TTL_SECONDS ?? 30) + 10) * 1000) / speed;
  while (active && Date.now() < end && (!config.onActors || orderLocations.size)) await delay(200);
  active = false;
  for (const controller of sseControllers) controller.abort();
  await Promise.all(riderTasks);
  await Promise.allSettled(sseTasks);
  config.signal.removeEventListener("abort", stop);
  const invariants = config.onActors ? { checked: false } : await checkDatabaseInvariants(actors.riders);
  metrics.pending = orderLocations.size;
  metrics.expired = invariants.checked && "expired_offers" in invariants ? invariants.expired_offers : null;
  const latencies = [...metrics.latenciesMs].sort((a, b) => a - b);
  const percentile = (p: number) =>
    latencies.length ? latencies[Math.min(latencies.length - 1, Math.ceil(p * latencies.length) - 1)] : null;
  const report = {
    all_moving: allMoving,
    seed,
    base_url: baseUrl,
    riders: targetRiders,
    target_orders: targetOrders,
    creation_ms: creationMs,
    duration_seconds: Math.round((Date.now() - startedAt) / 1000),
    ...metrics,
    latenciesMs: undefined,
    acceptance_p95_ms: acceptanceMs.sort((a, b) => a - b)[Math.ceil(acceptanceMs.length * 0.95) - 1] ?? null,
    workflow_latency_ms: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
    invariants,
  };
  return report;
}
