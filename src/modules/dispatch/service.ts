import { randomUUID } from "node:crypto";
import { OrderStatus, Prisma } from "@prisma/client";
import { env } from "../../config/env";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { geoKey, metadataKey, redis, seenKey } from "../../infra/redis/client";
import { addCompatibleStops, type Point, type Stop } from "./routing";

type DispatchOrder = {
  id: string;
  status: OrderStatus;
  assignedRiderId: string | null;
  deliveryLat: number;
  deliveryLng: number;
  restaurant: { lat: number; lng: number };
};

async function getCandidateIds(point: Point): Promise<Array<{ id: string; distance: number }>> {
  const raw = await redis.call(
    "GEOSEARCH", geoKey, "FROMLONLAT", String(point.lng), String(point.lat),
    "BYRADIUS", String(env.DISPATCH_MAX_RADIUS_KM), "km", "ASC", "COUNT", "200", "WITHDIST"
  );
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const row = entry as [string, string];
    return { id: row[0], distance: Number(row[1]) };
  }).filter((row) => row.distance <= env.DISPATCH_MAX_RADIUS_KM);
}

async function createRetry(orderId: string, attempt: number): Promise<void> {
  const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6)) + Math.floor(Math.random() * 500);
  await prisma.outbox.create({
    data: { type: "DISPATCH_RETRY", payload: { order_id: orderId, delay_ms: delay } }
  });
}

async function routeCanAccept(riderId: string, order: DispatchOrder, current: Point): Promise<boolean> {
  if (!env.ENABLE_BATCHING) {
    return (await prisma.assignment.count({ where: { riderId, releasedAt: null } })) === 0;
  }
  const active = await prisma.assignment.findMany({
    where: { riderId, releasedAt: null },
    include: { order: { include: { restaurant: true } } }
  });
  if (active.length === 0) return true;
  if (active.length >= 2) return false;
  const stops: Stop[] = [];
  for (const assignment of active) {
    if (assignment.order.status === OrderStatus.READY) {
      stops.push({
        order_id: assignment.orderId, type: "PICKUP",
        lat: assignment.order.restaurant.lat, lng: assignment.order.restaurant.lng
      });
    }
    if (assignment.order.status === OrderStatus.READY || assignment.order.status === OrderStatus.PICKED_UP) {
      stops.push({
        order_id: assignment.orderId, type: "DROPOFF",
        lat: assignment.order.deliveryLat, lng: assignment.order.deliveryLng
      });
    }
  }
  const candidateStops = addCompatibleStops(
    current, stops,
    { order_id: order.id, type: "PICKUP", lat: order.restaurant.lat, lng: order.restaurant.lng },
    { order_id: order.id, type: "DROPOFF", lat: order.deliveryLat, lng: order.deliveryLng }
  );
  return candidateStops !== null;
}

export async function dispatchOrder(orderId: string): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { restaurant: true }
  });
  if (!order || order.status !== OrderStatus.READY || order.assignedRiderId) return;
  const pending = await prisma.offer.findFirst({ where: { orderId, state: "PENDING" } });
  if (pending) return;

  const candidates = await getCandidateIds(order.restaurant);
  const recentAttempts = await prisma.dispatchAttempt.findMany({
    where: {
      orderId,
      outcome: { in: ["TIMED_OUT", "DECLINED"] },
      attemptedAt: { gte: new Date(Date.now() - 5 * 60_000) }
    },
    select: { riderId: true }
  });
  const recentlyTried = new Set(recentAttempts.flatMap((attempt) => attempt.riderId ? [attempt.riderId] : []));
  const nowSeconds = Date.now() / 1000;
  const radii = [...new Set([
    env.DISPATCH_RADIUS_KM,
    Math.min(5, env.DISPATCH_MAX_RADIUS_KM),
    env.DISPATCH_MAX_RADIUS_KM
  ])].sort((a, b) => a - b);
  const eligible: Array<{ id: string; distance: number; localDemand: number; localSupply: number }> = [];
  let fallbackEligible: typeof eligible = [];
  const visited = new Set<string>();
  for (const radius of radii) {
    const stageEligible: typeof eligible = [];
    for (const candidate of candidates.filter((item) => item.distance <= radius && !visited.has(item.id))) {
      visited.add(candidate.id);
      const lastSeen = await redis.zscore(seenKey, candidate.id);
      if (!lastSeen || nowSeconds - Number(lastSeen) >= env.RIDER_OFFLINE_SECONDS) continue;
      const rider = await prisma.rider.findUnique({ where: { id: candidate.id } });
      const assignmentLimit = Math.min(rider?.capacity ?? 0, env.ENABLE_BATCHING ? 2 : 1);
      if (!rider || !rider.availability || rider.activeCount + rider.reservedCount >= assignmentLimit) continue;
      const metadata = await redis.hmget(metadataKey, `${candidate.id}:lat`, `${candidate.id}:lng`);
      const localLat = Number(metadata[0]);
      const localLng = Number(metadata[1]);
      if (!Number.isFinite(localLat) || !Number.isFinite(localLng)) continue;
      const compatible = await routeCanAccept(rider.id, order, { lat: localLat, lng: localLng });
      if (!compatible) continue;
      const [nearbyRiders, nearbyOrders] = await Promise.all([
        redis.call("GEOSEARCH", geoKey, "FROMLONLAT", String(localLng), String(localLat), "BYRADIUS", "2", "km", "COUNT", "20"),
        prisma.order.count({
          where: {
            status: OrderStatus.READY, assignedRiderId: null,
            restaurant: {
              lat: { gte: localLat - 0.02, lte: localLat + 0.02 },
              lng: { gte: localLng - 0.02, lte: localLng + 0.02 }
            }
          }
        })
      ]);
      const ids = Array.isArray(nearbyRiders) ? nearbyRiders.map(String) : [];
      const freeRiders = ids.length ? await prisma.rider.count({
        where: { id: { in: ids }, availability: true, activeCount: { lt: 2 } }
      }) : 0;
      const localSupply = Math.max(0, freeRiders);
      const localDemand = nearbyOrders;
      const scarcityPenalty = env.ENABLE_SURGE && localDemand > localSupply
        ? Math.min(0.5, (localDemand - localSupply) * 0.1)
        : 0;
      stageEligible.push({ id: rider.id, distance: candidate.distance + scarcityPenalty, localDemand, localSupply });
    }
    const alternatives = stageEligible.filter((candidate) => !recentlyTried.has(candidate.id));
    if (alternatives.length) {
      eligible.push(...alternatives);
      break;
    }
    if (stageEligible.length) fallbackEligible = stageEligible;
  }
  if (!eligible.length) eligible.push(...fallbackEligible);
  const orderedCandidates = eligible.sort((a, b) => a.distance - b.distance);
  const attempt = await prisma.dispatchAttempt.count({ where: { orderId } });
  for (const candidate of orderedCandidates) {
    const freshSeen = await redis.zscore(seenKey, candidate.id);
    if (!freshSeen || Date.now() / 1000 - Number(freshSeen) >= env.RIDER_OFFLINE_SECONDS) continue;
    try {
      const offer = await prisma.$transaction(async (tx) => {
        const orderLocked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE
        `;
        if (!orderLocked.length) return null;
        const riderLocked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM riders WHERE id = ${candidate.id}::uuid FOR UPDATE
        `;
        if (!riderLocked.length) return null;
        const currentOrder = await tx.order.findUnique({ where: { id: orderId } });
        const currentRider = await tx.rider.findUnique({ where: { id: candidate.id } });
        if (!currentOrder || currentOrder.status !== OrderStatus.READY || currentOrder.assignedRiderId) return null;
        const assignmentLimit = currentRider
          ? Math.min(currentRider.capacity, env.ENABLE_BATCHING ? 2 : 1)
          : 0;
        if (!currentRider || currentRider.activeCount + currentRider.reservedCount >= assignmentLimit) return null;
        if (await tx.offer.findFirst({ where: { orderId, state: "PENDING" } })) return null;
        const inserted = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO offers (id, order_id, rider_id, state, expires_at, created_at)
          VALUES (
            ${randomUUID()}::uuid, ${orderId}::uuid, ${candidate.id}::uuid, 'PENDING',
            clock_timestamp() + (${env.OFFER_TTL_SECONDS} * interval '1 second'),
            clock_timestamp()
          )
          RETURNING id
        `;
        const offerId = inserted[0]?.id;
        if (!offerId) throw new Error("Offer insertion did not return an ID");
        await tx.rider.update({ where: { id: candidate.id }, data: { reservedCount: { increment: 1 } } });
        await tx.dispatchAttempt.create({
          data: { orderId, riderId: candidate.id, outcome: "OFFERED" }
        });
        await tx.outbox.create({
          data: {
            type: "OFFER_EXPIRY",
            payload: { offer_id: offerId, order_id: orderId, delay_ms: env.OFFER_TTL_SECONDS * 1000 }
          }
        });
        await tx.outbox.create({
          data: {
            type: "ORDER_EVENT",
            payload: { order_id: orderId, event: "offer_created", offer_id: offerId }
          }
        });
        return { id: offerId };
      }, { isolationLevel: "ReadCommitted" });
      if (offer) return;
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        throw error;
      }
    }
  }
  await prisma.dispatchAttempt.create({ data: { orderId, outcome: "NO_ELIGIBLE_RIDER" } });
  await createRetry(orderId, attempt);
}

export async function expireOffer(offerId: string): Promise<void> {
  const offerInfo = await prisma.offer.findUnique({ where: { id: offerId }, select: { orderId: true, riderId: true } });
  if (!offerInfo) return;
  const outcome = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${offerInfo.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM riders WHERE id = ${offerInfo.riderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM offers WHERE id = ${offerId}::uuid FOR UPDATE`;
    const offer = await tx.offer.findUnique({ where: { id: offerId } });
    if (!offer || offer.state !== "PENDING") return "noop";
    const dbNow = await tx.$queryRaw<Array<{ expired: boolean }>>`
      SELECT expires_at <= clock_timestamp() AS expired FROM offers WHERE id = ${offerId}::uuid
    `;
    if (!dbNow[0]?.expired) {
      return Math.max(1, offer.expiresAt.getTime() - Date.now());
    }
    await tx.offer.update({ where: { id: offerId }, data: { state: "EXPIRED" } });
    await tx.rider.update({ where: { id: offer.riderId }, data: { reservedCount: { decrement: 1 } } });
    await tx.dispatchAttempt.create({ data: { orderId: offer.orderId, riderId: offer.riderId, outcome: "TIMED_OUT" } });
    await tx.outbox.create({ data: { type: "DISPATCH_RETRY", payload: { order_id: offer.orderId, delay_ms: 0 } } });
    return "expired";
  });
  if (typeof outcome === "number") {
    await prisma.outbox.create({
      data: { type: "OFFER_EXPIRY", payload: { offer_id: offerId, order_id: offerInfo.orderId, delay_ms: outcome } }
    });
  }
}

export async function acceptOffer(riderId: string, offerId: string) {
  const info = await prisma.offer.findUnique({ where: { id: offerId }, select: { orderId: true, riderId: true } });
  if (!info || info.riderId !== riderId) throw new AppError(404, "OFFER_NOT_FOUND", "Offer not found");
  const lastSeen = await redis.zscore(seenKey, riderId);
  if (!lastSeen || Date.now() / 1000 - Number(lastSeen) >= env.RIDER_OFFLINE_SECONDS) {
    throw new AppError(409, "RIDER_OFFLINE", "A recent location ping is required to accept offers");
  }
  const metadata = await redis.hmget(metadataKey, `${riderId}:lat`, `${riderId}:lng`);
  const current: Point = { lat: Number(metadata[0]), lng: Number(metadata[1]) };
  if (!Number.isFinite(current.lat) || !Number.isFinite(current.lng)) {
    throw new AppError(503, "LOCATION_UNAVAILABLE", "Rider location is unavailable");
  }
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM orders WHERE id = ${info.orderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM riders WHERE id = ${riderId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM offers WHERE id = ${offerId}::uuid FOR UPDATE`;
    const offer = await tx.offer.findUnique({ where: { id: offerId } });
    if (!offer || offer.riderId !== riderId) return { error: "missing" as const };
    const existing = await tx.assignment.findUnique({ where: { orderId: info.orderId } });
    if (offer.state === "ACCEPTED" && existing?.riderId === riderId) {
      return { order_id: info.orderId, rider_id: riderId, status: OrderStatus.READY };
    }
    if (offer.state !== "PENDING") return { error: "closed" as const };
    const deadline = await tx.$queryRaw<Array<{ valid: boolean }>>`
      SELECT expires_at > clock_timestamp() AS valid FROM offers WHERE id = ${offerId}::uuid
    `;
    if (!deadline[0]?.valid) {
      await tx.offer.update({ where: { id: offerId }, data: { state: "EXPIRED" } });
      await tx.rider.update({ where: { id: riderId }, data: { reservedCount: { decrement: 1 } } });
      await tx.outbox.create({
        data: { type: "DISPATCH_RETRY", payload: { order_id: info.orderId, delay_ms: 0 } }
      });
      return { error: "expired" as const };
    }
    const order = await tx.order.findUnique({
      where: { id: info.orderId },
      include: { restaurant: true }
    });
    const rider = await tx.rider.findUnique({ where: { id: riderId } });
    if (!order || order.status !== OrderStatus.READY || order.assignedRiderId) return { error: "closed" as const };
    const assignmentLimit = rider ? Math.min(rider.capacity, env.ENABLE_BATCHING ? 2 : 1) : 0;
    if (!rider || rider.reservedCount < 1 || rider.activeCount + rider.reservedCount > assignmentLimit) {
      return { error: "capacity" as const };
    }
    const currentAssignments = await tx.assignment.findMany({
      where: { riderId, releasedAt: null },
      include: { order: { include: { restaurant: true } } }
    });
    if (currentAssignments.length > 0) {
      const stops: Stop[] = [];
      for (const assignment of currentAssignments) {
        if (assignment.order.status === OrderStatus.READY) {
          stops.push({
            order_id: assignment.orderId, type: "PICKUP",
            lat: assignment.order.restaurant.lat, lng: assignment.order.restaurant.lng
          });
        }
        if (assignment.order.status === OrderStatus.READY || assignment.order.status === OrderStatus.PICKED_UP) {
          stops.push({
            order_id: assignment.orderId, type: "DROPOFF",
            lat: assignment.order.deliveryLat, lng: assignment.order.deliveryLng
          });
        }
      }
      const route = addCompatibleStops(current, stops,
        { order_id: order.id, type: "PICKUP", lat: order.restaurant.lat, lng: order.restaurant.lng },
        { order_id: order.id, type: "DROPOFF", lat: order.deliveryLat, lng: order.deliveryLng });
      if (!route) {
        await tx.offer.update({ where: { id: offerId }, data: { state: "REVOKED" } });
        await tx.rider.update({ where: { id: riderId }, data: { reservedCount: { decrement: 1 } } });
        await tx.outbox.create({
          data: { type: "DISPATCH_RETRY", payload: { order_id: info.orderId, delay_ms: 0 } }
        });
        return { error: "incompatible" as const };
      }
      await tx.routePlan.upsert({
        where: { riderId },
        create: { riderId, stops: route as unknown as Prisma.InputJsonValue },
        update: { stops: route as unknown as Prisma.InputJsonValue, version: { increment: 1 } }
      });
    } else {
      const stops: Stop[] = [
        { order_id: order.id, type: "PICKUP", lat: order.restaurant.lat, lng: order.restaurant.lng },
        { order_id: order.id, type: "DROPOFF", lat: order.deliveryLat, lng: order.deliveryLng }
      ];
      await tx.routePlan.upsert({
        where: { riderId },
        create: { riderId, stops: stops as unknown as Prisma.InputJsonValue },
        update: { stops: stops as unknown as Prisma.InputJsonValue, version: { increment: 1 } }
      });
    }
    await tx.assignment.create({ data: { orderId: order.id, riderId } });
    const assignedOrder = await tx.order.update({
      where: { id: order.id },
      data: { assignedRiderId: riderId, version: { increment: 1 } }
    });
    await tx.offer.update({ where: { id: offerId }, data: { state: "ACCEPTED" } });
    await tx.rider.update({
      where: { id: riderId },
      data: { reservedCount: { decrement: 1 }, activeCount: { increment: 1 } }
    });
    const version = assignedOrder.version;
    await tx.orderEvent.create({
      data: { orderId: order.id, version, eventType: "RIDER_ASSIGNED", payload: { order_id: order.id, rider_id: riderId } }
    });
    await tx.outbox.create({
      data: {
        type: "ORDER_EVENT",
        payload: { order_id: order.id, event: "rider_assigned", rider_id: riderId, status: assignedOrder.status, version }
      }
    });
    return { order_id: order.id, rider_id: riderId, status: OrderStatus.READY };
  }, { isolationLevel: "ReadCommitted" });

  if ("error" in result) {
    if (result.error === "expired") throw new AppError(409, "OFFER_EXPIRED", "Offer has expired");
    if (result.error === "capacity") throw new AppError(409, "RIDER_CAPACITY", "Rider has no available capacity");
    if (result.error === "incompatible") throw new AppError(409, "ROUTE_INCOMPATIBLE", "Offer is no longer compatible with the rider route");
    throw new AppError(409, "OFFER_CLOSED", "Offer is no longer available");
  }
  return result;
}
