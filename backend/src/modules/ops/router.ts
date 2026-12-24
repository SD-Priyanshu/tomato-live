import { Router } from "express";
import { Role } from "@prisma/client";
import { authenticate, requireRoles } from "../../middleware/auth";
import { prisma } from "../../infra/db/prisma";
import { redis, seenKey } from "../../infra/redis/client";
import { AppError } from "../../errors/app-error";
import { env } from "../../config/env";
import { RATE_LIMITS_PER_MINUTE } from "../../middleware/rate-limit";

export const opsRouter = Router();
opsRouter.use(authenticate, requireRoles(Role.ADMIN));

opsRouter.get("/ops/metrics", async (_req, res) => {
  const [orders, counts, outbox, riders, dispatchAttempts, activeRoutes, readyUnassigned] = await Promise.all([
    prisma.order.count(),
    prisma.order.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.outbox.count({ where: { publishedAt: null } }),
    redis.call("ZCOUNT", seenKey, Date.now() / 1000 - env.RIDER_OFFLINE_SECONDS, "+inf"),
    prisma.dispatchAttempt.groupBy({ by: ["outcome"], _count: { _all: true } }),
    prisma.routePlan.count(),
    prisma.order.count({ where: { status: "READY", assignedRiderId: null } })
  ]);
  res.json({
    last_dispatch: JSON.parse(await redis.get("tomato:dispatch:last") ?? "null"),
    orders_total: orders,
    orders_by_status: Object.fromEntries(counts.map((row) => [row.status, row._count._all])),
    online_riders: Number(riders),
    unpublished_outbox: outbox,
    ready_unassigned_orders: readyUnassigned,
    active_routes: activeRoutes,
    dispatch_attempts_by_outcome: Object.fromEntries(
      dispatchAttempts.map((row) => [row.outcome, row._count._all])
    ),
    features: {
      route_batching: env.ENABLE_BATCHING,
      surge_aware_dispatch: env.ENABLE_SURGE,
      rate_limiting: env.ENABLE_RATE_LIMIT
    },
    rate_limits_per_minute: {
      login: RATE_LIMITS_PER_MINUTE.login,
      order_creation: RATE_LIMITS_PER_MINUTE.orderCreation,
      support: RATE_LIMITS_PER_MINUTE.support,
      rider_location: RATE_LIMITS_PER_MINUTE.riderLocation
    },
    generated_at: new Date().toISOString()
  });
});

opsRouter.get("/ops/delays", async (_req, res) => {
  const recent = await prisma.order.findMany({
    where: { status: { in: ["PLACED", "ACCEPTED", "READY", "PICKED_UP"] } },
    include: { assignment: true, offers: { where: { state: "EXPIRED" } } },
    take: 500,
    orderBy: { updatedAt: "asc" }
  });
  const counts: Record<string, number> = {};
  for (const order of recent) {
    let reason = "UNKNOWN";
    if (order.paymentStatus !== "PAID") reason = "PAYMENT_PENDING";
    else if (Date.now() - order.createdAt.getTime() > 60 * 60_000) reason = "ETA_EXCEEDED";
    else if (order.status === "PLACED" || order.status === "ACCEPTED") reason = "RESTAURANT_PREPARING";
    else if (order.status === "READY" && !order.assignment) reason = order.offers.length ? "OFFER_TIMEOUT" : "WAITING_FOR_RIDER";
    else if (order.assignment && order.assignedRiderId) {
      const lastSeen = await redis.zscore(seenKey, order.assignedRiderId);
      reason = !lastSeen || Date.now() / 1000 - Number(lastSeen) >= env.RIDER_OFFLINE_SECONDS
        ? "RIDER_OFFLINE"
        : order.status === "PICKED_UP" ? "DELIVERY_IN_PROGRESS" : Date.now() - order.assignment.assignedAt.getTime() >= 600_000 ? "PICKUP_DELAY" : "NO_DELAY";
    }
    counts[reason] = (counts[reason] ?? 0) + 1;
  }
  res.json({ counts, sample_size: recent.length, generated_at: new Date().toISOString() });
});

export async function assertReady(): Promise<void> {
  try {
    if (redis.status !== "ready") throw new AppError(503, "REDIS_UNAVAILABLE", "Redis is unavailable");
    await prisma.$queryRaw`SELECT 1`;
    await redis.ping();
    if (env.HOSTED_MODE) {
      const host = process.env.PRIVATE_WORKER_PROBE === "true" ? "worker" : "127.0.0.1";
      const worker = await fetch(`http://${host}:3001/ready`, { signal: AbortSignal.timeout(1500) });
      if (!worker.ok) throw new AppError(503, "WORKER_UNAVAILABLE", "Worker is not ready");
    }
    const heartbeat = await redis.get("tomato:worker:heartbeat");
    if (!heartbeat || Date.now() - Number(heartbeat) > 20_000) {
      throw new AppError(503, "WORKER_UNAVAILABLE", "Worker heartbeat is stale");
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(503, "DEPENDENCY_UNAVAILABLE", "A required dependency is unavailable");
  }
}

export async function isLiveRider(id: string): Promise<boolean> {
  const last = await redis.zscore(seenKey, id);
  return Boolean(last && Date.now() / 1000 - Number(last) < env.RIDER_OFFLINE_SECONDS);
}
