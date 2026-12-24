import { env } from "../../config/env";
import { prisma } from "../db/prisma";
import { dispatchQueue, expiryQueue } from "../queue/queues";
import { redis } from "../redis/client";

type OutboxRecord = { id: string; type: string; payload: Record<string, unknown> };

export async function publishOutboxBatch(): Promise<number> {
  const rows = await prisma.$transaction(async (tx) => {
    const selected = await tx.$queryRaw<OutboxRecord[]>`
      SELECT id, type, payload FROM outbox
      WHERE published_at IS NULL
      ORDER BY created_at
      LIMIT 50
      FOR UPDATE SKIP LOCKED
    `;
    if (selected.length) {
      await tx.outbox.updateMany({
        where: { id: { in: selected.map((row) => row.id) } },
        data: { attempts: { increment: 1 } }
      });
    }
    return selected;
  });
  let published = 0;
  for (const row of rows) {
    try {
      const orderId = String(row.payload.order_id ?? "");
      if (row.type === "DISPATCH_REQUESTED" || row.type === "DISPATCH_RETRY") {
        const delay = Math.max(0, Number(row.payload.delay_ms ?? 0));
        await dispatchQueue.add("dispatch-order", { order_id: orderId }, {
          jobId: row.id,
          delay,
          attempts: 8,
          backoff: { type: "exponential", delay: 1000 },
          removeOnComplete: env.HOSTED_MODE ? 100 : 1000,
          removeOnFail: env.HOSTED_MODE ? 200 : 5000
        });
      } else if (row.type === "OFFER_EXPIRY") {
        await expiryQueue.add("expire-offer", { offer_id: row.payload.offer_id }, {
          jobId: row.id,
          delay: Math.max(0, Number(row.payload.delay_ms ?? 0)),
          attempts: 8,
          backoff: { type: "exponential", delay: 1000 },
          removeOnComplete: env.HOSTED_MODE ? 100 : 1000,
          removeOnFail: env.HOSTED_MODE ? 200 : 5000
        });
      } else if (row.type === "ORDER_EVENT") {
        if (orderId && row.payload.event === "rider_assigned" && typeof row.payload.rider_id === "string") {
          const current = await prisma.order.findUnique({
            where: { id: orderId },
            include: { restaurant: true, assignment: true }
          });
          if (current && current.assignment && !current.assignment.releasedAt
            && current.status !== "DELIVERED" && current.status !== "CANCELLED") {
            await redis.sadd(`tomato:rider-orders:${row.payload.rider_id}`, orderId);
            await redis.hset(`tomato:order-meta:${orderId}`, {
              status: current.status,
              restaurant_lat: current.restaurant.lat,
              restaurant_lng: current.restaurant.lng,
              delivery_lat: current.deliveryLat,
              delivery_lng: current.deliveryLng
            });
          }
        } else if (row.payload.status && orderId) {
          if (row.payload.status === "DELIVERED" || row.payload.status === "CANCELLED") {
            if (Array.isArray(row.payload.rider_ids)) {
              for (const riderId of row.payload.rider_ids) {
                if (typeof riderId === "string") await redis.srem(`tomato:rider-orders:${riderId}`, orderId);
              }
            }
            await redis.del(`tomato:order-meta:${orderId}`);
          } else {
            await redis.hset(`tomato:order-meta:${orderId}`, "status", String(row.payload.status));
          }
        }
        if (orderId) {
          const publicPayload = { ...row.payload };
          delete publicPayload.rider_ids;
          await redis.publish(`tomato:order:${orderId}`, JSON.stringify(publicPayload));
        }
      } else if (row.type === "PAYMENT_PAID") {
        await redis.publish(`tomato:order:${orderId}`, JSON.stringify({ ...row.payload, event: "payment_paid" }));
      }
      await prisma.outbox.update({ where: { id: row.id }, data: { publishedAt: new Date() } });
      published++;
    } catch (error) {
      await prisma.outbox.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
      throw error;
    }
  }
  return published;
}
