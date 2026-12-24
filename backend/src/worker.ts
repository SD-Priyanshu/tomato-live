import { createServer } from "node:http";
import { Worker } from "bullmq";
import { OrderStatus } from "@prisma/client";
import { env } from "./config/env";
import { prisma } from "./infra/db/prisma";
import { publishOutboxBatch } from "./infra/outbox/relay";
import { queueConnection } from "./infra/queue/queues";
import { geoKey, redis, seenKey } from "./infra/redis/client";
import { dispatchOrder, expireOffer } from "./modules/dispatch/service";

const dispatchWorker = new Worker("tomato-dispatch", async (job) => {
  await dispatchOrder(String(job.data.order_id));
}, { connection: queueConnection, concurrency: env.WORKER_CONCURRENCY });

const expiryWorker = new Worker("tomato-offer-expiry", async (job) => {
  await expireOffer(String(job.data.offer_id));
}, { connection: queueConnection, concurrency: env.WORKER_CONCURRENCY });

for (const worker of [dispatchWorker, expiryWorker]) {
  worker.on("failed", (job, error) => {
    console.error("Queue job failed", { queue: worker.name, job_id: job?.id, error: error.message });
  });
}

let lastRelaySuccess = 0;
let relayBusy = false;
let reconciliationBusy = false;
const relayTimer = setInterval(async () => {
  if (relayBusy) return;
  relayBusy = true;
  try {
    // Public portfolio writes come from a locked demo run. Keep a slower
    // recovery sweep for delayed jobs and unpublished rows after a crash.
    if (env.HOSTED_MODE === "portfolio" && Date.now() - lastRelaySuccess < 10000 &&
        !(await redis.exists("tomato:control:lock"))) return;
    await publishOutboxBatch();
    lastRelaySuccess = Date.now();
  } catch (error) {
    console.error("Outbox relay failed", error);
  } finally {
    relayBusy = false;
  }
}, env.HOSTED_MODE === "portfolio" ? 1000 : 250);
relayTimer.unref();

const heartbeatTimer = setInterval(() => {
  void redis.set("tomato:worker:heartbeat", String(Date.now()), "EX", 20)
    .catch(() => console.error("Worker heartbeat unavailable"));
}, 5_000);
heartbeatTimer.unref();

const reconcileTimer = setInterval(async () => {
  if (reconciliationBusy) return;
  reconciliationBusy = true;
  try {
    const expired = await prisma.offer.findMany({
      where: { state: "PENDING", expiresAt: { lte: new Date() } },
      select: { id: true },
      take: 500
    });
    for (const offer of expired) {
      await expireOffer(offer.id);
    }
    const stranded = await prisma.order.findMany({
      where: {
        status: OrderStatus.READY,
        assignedRiderId: null,
        offers: { none: { state: "PENDING" } }
      },
      select: { id: true, createdAt: true },
      take: 500
    });
    for (const order of stranded) {
      const lastAttempt = await prisma.dispatchAttempt.findFirst({
        where: { orderId: order.id },
        orderBy: { attemptedAt: "desc" },
        select: { attemptedAt: true }
      });
      if (lastAttempt && Date.now() - lastAttempt.attemptedAt.getTime() < 30_000) continue;
      if (!lastAttempt && Date.now() - order.createdAt.getTime() < 30_000) continue;
      await prisma.$transaction(async (tx) => {
        await tx.dispatchAttempt.create({ data: { orderId: order.id, outcome: "RECONCILE_QUEUED" } });
        await tx.outbox.create({
          data: { type: "DISPATCH_RETRY", payload: { order_id: order.id, delay_ms: 0 } }
        });
      });
    }
  } catch (error) {
    console.error("Dispatch reconciliation failed", error);
  } finally {
    reconciliationBusy = false;
  }
}, env.HOSTED_MODE === "portfolio" ? 30_000 : 10_000);
reconcileTimer.unref();

const staleLocationScript = `
local cutoff = tonumber(ARGV[1])
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', cutoff, 'LIMIT', 0, 500)
local removed = {}
for _, id in ipairs(ids) do
  local latest = tonumber(redis.call('ZSCORE', KEYS[1], id) or '0')
  if latest <= cutoff then
    redis.call('ZREM', KEYS[1], id)
    redis.call('ZREM', KEYS[2], id)
    table.insert(removed, id)
  end
end
return removed
`;
const locationCleanupTimer = setInterval(async () => {
  try {
    const staleRiders = await redis.eval(
      staleLocationScript, 2, seenKey, geoKey,
      Date.now() / 1000 - env.RIDER_OFFLINE_SECONDS
    ) as string[];
    for (const riderId of staleRiders) {
      const orderIds = await redis.smembers(`tomato:rider-orders:${riderId}`);
      for (const orderId of orderIds) {
        await redis.publish(`tomato:order:${orderId}`, JSON.stringify({
          event: "tracking_stale", order_id: orderId, rider_id: riderId,
          location_stale: true, updated_at: new Date().toISOString()
        }));
      }
    }
  } catch (error) {
    console.error("Rider freshness cleanup failed", error);
  }
}, 5_000);
locationCleanupTimer.unref();

async function rebuildActiveRiderMappings(): Promise<void> {
  const active = await prisma.assignment.findMany({
    where: { releasedAt: null },
    include: { order: { include: { restaurant: true } } }
  });
  for (const assignment of active) {
    await redis.sadd(`tomato:rider-orders:${assignment.riderId}`, assignment.orderId);
    await redis.hset(`tomato:order-meta:${assignment.orderId}`, {
      status: assignment.order.status,
      restaurant_lat: assignment.order.restaurant.lat,
      restaurant_lng: assignment.order.restaurant.lng,
      delivery_lat: assignment.order.deliveryLat,
      delivery_lng: assignment.order.deliveryLng
    });
  }
}
redis.on("ready", () => void rebuildActiveRiderMappings().catch((error: unknown) => {
  console.error("Could not rebuild active tracking mappings", error);
}));

console.info("Tomato Live workers started");
let stopping = false;
const probe = createServer(async (req, res) => {
  if (req.url !== "/ready") return res.writeHead(404).end();
  try {
    const consumers = [dispatchWorker, expiryWorker];
    if (stopping || Date.now() - lastRelaySuccess > 15000 ||
        consumers.some(worker => !worker.isRunning() || worker.isPaused())) {
      return res.writeHead(503).end();
    }
    await Promise.all([
      prisma.$queryRaw`SELECT 1`,
      redis.ping(),
      ...consumers.map(async worker => { if ((await worker.waitUntilReady()).status !== "ready") throw new Error("Queue disconnected"); })
    ]);
    res.writeHead(200).end();
  } catch {
    res.writeHead(503).end();
  }
});
probe.listen(3001, process.env.PRIVATE_WORKER_PROBE === "true" ? "0.0.0.0" : "127.0.0.1");
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  probe.close();
  console.info(`Received ${signal}; draining workers`);
  clearInterval(relayTimer);
  clearInterval(heartbeatTimer);
  clearInterval(reconcileTimer);
  clearInterval(locationCleanupTimer);
  await Promise.allSettled([dispatchWorker.close(), expiryWorker.close()]);
  await Promise.allSettled([
    prisma.$disconnect(), redis.quit(), queueConnection.quit()
  ]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));


