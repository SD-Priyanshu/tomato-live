import { Role } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { authenticate } from "../../middleware/auth";
import { acceptOffer } from "../dispatch/service";
import { maxGeoLatitude, geoKey, metadataKey, redis, seenKey } from "../../infra/redis/client";
import { rateLimit, RATE_LIMITS_PER_MINUTE } from "../../middleware/rate-limit";
import { distanceKm, remainingEta } from "../dispatch/routing";

const riderParams = z.object({ id: z.string().uuid() });
const position = z.object({
  lat: z.number().finite().min(-maxGeoLatitude).max(maxGeoLatitude),
  lng: z.number().finite().min(-180).max(180),
  timestamp: z.number().int().positive().optional()
});

const locationScript = `
local incoming = tonumber(ARGV[3])
local previous = tonumber(redis.call('HGET', KEYS[3], ARGV[1] .. ':client_ts') or '0')
if incoming > 0 and previous > 0 and incoming < previous then return 0 end
local now = tonumber(ARGV[4])
redis.call('GEOADD', KEYS[1], ARGV[5], ARGV[6], ARGV[1])
redis.call('ZADD', KEYS[2], now, ARGV[1])
redis.call('HSET', KEYS[3], ARGV[1] .. ':lat', ARGV[6], ARGV[1] .. ':lng', ARGV[5])
if incoming > 0 then redis.call('HSET', KEYS[3], ARGV[1] .. ':client_ts', incoming) end
return 1
`;

export const ridersRouter = Router();
ridersRouter.use(authenticate);

async function assertOwnRider(riderId: string, userId: string) {
  const rider = await prisma.rider.findUnique({ where: { id: riderId }, include: { user: true } });
  if (!rider) throw new AppError(404, "RIDER_NOT_FOUND", "Rider not found");
  if (rider.userId !== userId) throw new AppError(403, "FORBIDDEN", "You can only act as yourself");
  return rider;
}

ridersRouter.get("/me", rateLimit(120, 60, "rider-profile"), async (req, res) => {
  if (req.actor?.role !== Role.RIDER) throw new AppError(403, "FORBIDDEN", "Riders only");
  const rider = await prisma.rider.findUnique({
    where: { userId: req.actor.id },
    include: { routePlan: true }
  });
  if (!rider) throw new AppError(404, "RIDER_NOT_FOUND", "Rider profile not found");
  const [lastSeen, coordinates] = await Promise.all([
    redis.zscore(seenKey, rider.id),
    redis.hmget(metadataKey, `${rider.id}:lat`, `${rider.id}:lng`)
  ]);
  const online = Boolean(lastSeen && Date.now() / 1000 - Number(lastSeen) < env.RIDER_OFFLINE_SECONDS);
  const lat = Number(coordinates[0]);
  const lng = Number(coordinates[1]);
  res.json({
    id: rider.id,
    capacity: rider.capacity,
    active_count: rider.activeCount,
    reserved_count: rider.reservedCount,
    availability: rider.availability,
    online,
    last_seen: online && lastSeen ? new Date(Number(lastSeen) * 1000).toISOString() : null,
    location: online && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null,
    route_plan: rider.routePlan
      ? { version: rider.routePlan.version, stops: rider.routePlan.stops }
      : null
  });
});

ridersRouter.post("/:id/location", rateLimit(RATE_LIMITS_PER_MINUTE.riderLocation, 60, "rider-location"), async (req, res) => {
  const { id } = riderParams.parse(req.params);
  if (req.actor?.role !== Role.RIDER) throw new AppError(403, "FORBIDDEN", "Riders only");
  await assertOwnRider(id, req.actor.id);
  const point = position.parse(req.body);
  const now = Date.now();
  if (point.timestamp && Math.abs(now - point.timestamp) > 30_000) {
    throw new AppError(400, "STALE_LOCATION", "Location timestamp must be within 30 seconds of server time");
  }
  const result = await redis.eval(
    locationScript, 3, geoKey, seenKey, metadataKey,
    id, String(now / 1000), point.timestamp ?? 0, now / 1000, point.lng, point.lat
  );
  if (Number(result) === 0) throw new AppError(409, "STALE_LOCATION", "Older location sample was already received");
  const activeOrders = await redis.smembers(`tomato:rider-orders:${id}`);
  const plan = activeOrders.length ? await prisma.routePlan.findUnique({ where: { riderId: id } }) : null;
  for (const orderId of activeOrders) {
    const metadata = await redis.hgetall(`tomato:order-meta:${orderId}`);
    if (!metadata.status || ["DELIVERED", "CANCELLED"].includes(metadata.status)) continue;
    const destination = metadata.status === "PICKED_UP"
      ? { lat: Number(metadata.delivery_lat), lng: Number(metadata.delivery_lng) }
      : { lat: Number(metadata.restaurant_lat), lng: Number(metadata.restaurant_lng) };
    let remaining = distanceKm({ lat: point.lat, lng: point.lng }, destination);
    if (metadata.status === "READY") {
      remaining += distanceKm(destination, { lat: Number(metadata.delivery_lat), lng: Number(metadata.delivery_lng) }) + 0.083;
    }
    const eta = remainingEta(point, orderId, plan?.stops, remaining);
    await redis.publish(`tomato:order:${orderId}`, JSON.stringify({
      event: "rider_location",
      order_id: orderId,
      rider_id: id,
      lat: point.lat,
      lng: point.lng,
      eta_seconds: eta,
      status: metadata.status,
      location_stale: false,
      updated_at: new Date(now).toISOString()
    }));
    await redis.publish(`tomato:order:${orderId}`, JSON.stringify({
      event: "eta", order_id: orderId, eta_seconds: eta, computed_at: new Date(now).toISOString()
    }));
  }
  res.status(200).json({ received: true, server_time: new Date(now).toISOString() });
});

ridersRouter.get("/:id/offers", rateLimit(120, 60, "rider-offers"), async (req, res) => {
  const { id } = riderParams.parse(req.params);
  if (req.actor?.role !== Role.RIDER) throw new AppError(403, "FORBIDDEN", "Riders only");
  const rider = await assertOwnRider(id, req.actor.id);
  const offers = await prisma.offer.findMany({
    where: { riderId: rider.id, state: "PENDING", expiresAt: { gt: new Date() } },
    select: { id: true, orderId: true },
    orderBy: { createdAt: "asc" }
  });
  res.json({ offers: offers.map((offer) => ({ offer_id: offer.id, order_id: offer.orderId })) });
});

ridersRouter.post("/:id/offers/:offerId/accept", rateLimit(60, 60, "rider-accept"), async (req, res) => {
  const { id } = riderParams.parse(req.params);
  const offerId = z.string().uuid().parse(req.params.offerId);
  if (req.actor?.role !== Role.RIDER) throw new AppError(403, "FORBIDDEN", "Riders only");
  const rider = await assertOwnRider(id, req.actor.id);
  const result = await acceptOffer(rider.id, offerId);
  res.json(result);
});
