import { OrderStatus, Role } from "@prisma/client";
import type { Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { redis } from "../../infra/redis/client";
import { authenticate } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rate-limit";
import { distanceKm, remainingEta, type Point } from "../dispatch/routing";

export const trackingRouter = Router();
trackingRouter.use(authenticate);
const activeStreams = new Set<Response>();

function openStream(req: Request, res: Response, next: (error?: unknown) => void): void {
  const orderId = z.string().uuid().parse(req.params.id);
  const rawLastId = req.header("Last-Event-ID");
  const lastEventId = rawLastId === undefined ? 0 : z.coerce.number().int().min(0).parse(rawLastId);
  void (async () => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { restaurant: true, assignment: true }
    });
    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    if (req.actor!.role !== Role.ADMIN
      && !(req.actor!.role === Role.CUSTOMER && order.customerId === req.actor!.id)) {
      throw new AppError(403, "FORBIDDEN", "Only the owning customer can track this order");
    }
    const connectionKey = `tomato:sse:${req.actor!.id}`;
    const connections = await redis.incr(connectionKey);
    if (connections === 1) await redis.expire(connectionKey, 3600);
    if (connections > 5 || (env.HOSTED_MODE && activeStreams.size >= 28)) {
      await redis.decr(connectionKey);
      throw new AppError(429, "SSE_CONNECTION_LIMIT", "Too many tracking streams for this customer");
    }

    const subscriber = redis.duplicate();
    let closed = false;
    let ready = false;
    let buffered: string[] = [];
    let lastVersion = lastEventId;
    let blockedEvents = 0;
    let heartbeat: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeStreams.delete(res);
      if (heartbeat) clearInterval(heartbeat);
      subscriber.removeListener("message", onMessage);
      void subscriber.unsubscribe(`tomato:order:${orderId}`)
        .catch((error: unknown) => req.log?.warn({ err: error, order_id: orderId }, "SSE unsubscribe failed"))
        .finally(() => subscriber.quit())
        .catch((error: unknown) => req.log?.warn({ err: error, order_id: orderId }, "SSE subscriber cleanup failed"));
      void redis.decr(connectionKey)
        .catch((error: unknown) => req.log?.warn({ err: error, order_id: orderId }, "SSE connection counter cleanup failed"));
    };
    const send = (name: string, data: unknown, version?: number) => {
      if (closed) return;
      const prefix = version ? `id: ${version}\n` : "";
      const accepted = res.write(`${prefix}event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
      if (version) lastVersion = Math.max(lastVersion, version);
      blockedEvents = accepted ? 0 : blockedEvents + 1;
      if (blockedEvents > 10) res.end();
    };
    const onMessage = (_channel: string, message: string) => {
      if (!ready && buffered.length < 250) buffered.push(message);
      else if (!ready) res.end();
      else {
        try {
          const event = JSON.parse(message) as { version?: number; event?: string; order_id?: string; status?: string };
          if (event.version && event.version <= lastVersion) return;
          const eventName = event.event === "rider_location" ? "rider_location"
            : event.event === "eta" ? "eta"
              : event.event === "tracking_stale" ? "tracking_stale"
                : event.event === "delivered" || event.status === "DELIVERED" ? "delivered" : "status";
          send(eventName, event, event.version);
        } catch (error) {
          req.log?.warn({ err: error, order_id: orderId }, "Ignoring malformed tracking event");
        }
      }
    };
    subscriber.on("message", onMessage);
    subscriber.on("error", (error) => req.log?.warn({ err: error, order_id: orderId }, "SSE Redis subscriber error"));
    activeStreams.add(res);
    res.on("close", cleanup);
    try {
      await subscriber.subscribe(`tomato:order:${orderId}`);
      res.status(200);
      res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no"
      });
      res.flushHeaders();
      if (closed) return;
      if (lastEventId > 0) {
        const replay = await prisma.orderEvent.findMany({
          where: { orderId, version: { gt: lastEventId } },
          orderBy: { version: "asc" },
          take: 100
        });
        for (const event of replay) {
          send(event.eventType === "STATUS_DELIVERED" ? "delivered" : "status", event.payload, event.version);
        }
      }
      const snapshotOrder = await prisma.order.findUnique({
        where: { id: orderId },
        include: { restaurant: true, assignment: true }
      });
      if (!snapshotOrder) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      const location = snapshotOrder.assignedRiderId
      ? await redis.hmget("tomato:{riders}:metadata", `${snapshotOrder.assignedRiderId}:lat`, `${snapshotOrder.assignedRiderId}:lng`)
      : [];
      const lastSeen = snapshotOrder.assignedRiderId
        ? await redis.zscore("tomato:{riders}:seen", snapshotOrder.assignedRiderId) : null;
      const stale = !lastSeen || Date.now() / 1000 - Number(lastSeen) >= env.RIDER_OFFLINE_SECONDS;
      let eta: number | null = snapshotOrder.status === OrderStatus.DELIVERED ? 0 : null;
      if (snapshotOrder.assignedRiderId && !stale
        && snapshotOrder.status !== OrderStatus.DELIVERED && snapshotOrder.status !== OrderStatus.CANCELLED) {
      const riderPoint: Point = { lat: Number(location[0]), lng: Number(location[1]) };
      if (Number.isFinite(riderPoint.lat) && Number.isFinite(riderPoint.lng)) {
        const destination = snapshotOrder.status === OrderStatus.PICKED_UP
          ? { lat: snapshotOrder.deliveryLat, lng: snapshotOrder.deliveryLng }
          : { lat: snapshotOrder.restaurant.lat, lng: snapshotOrder.restaurant.lng };
        let remaining = distanceKm(riderPoint, destination);
        if (snapshotOrder.status === OrderStatus.READY) {
          remaining += distanceKm(snapshotOrder.restaurant, { lat: snapshotOrder.deliveryLat, lng: snapshotOrder.deliveryLng }) + 0.083;
        }
        const plan = await prisma.routePlan.findUnique({ where: { riderId: snapshotOrder.assignedRiderId } });
        eta = remainingEta(riderPoint, snapshotOrder.id, plan?.stops, remaining);
      }
    }
      const snapshot = {
      order_id: snapshotOrder.id,
      status: snapshotOrder.status,
      rider_id: snapshotOrder.assignedRiderId,
      version: snapshotOrder.version,
      location: snapshotOrder.assignedRiderId && !stale
        && snapshotOrder.status !== OrderStatus.DELIVERED && snapshotOrder.status !== OrderStatus.CANCELLED
        ? { lat: Number(location[0]), lng: Number(location[1]) } : null,
      eta_seconds: eta,
      eta_is_estimate: true,
      updated_at: snapshotOrder.updatedAt.toISOString(),
      location_stale: snapshotOrder.assignedRiderId ? stale : false
      };
      send("snapshot", snapshot, snapshotOrder.version);
      ready = true;
      for (const message of buffered) onMessage(`tomato:order:${orderId}`, message);
      buffered = [];
      heartbeat = setInterval(() => {
      if (!closed) {
        void redis.expire(connectionKey, 3600);
        res.write(": heartbeat\n\n");
      }
      }, 15_000);
      heartbeat.unref();
    } catch (error) {
      cleanup();
      throw error;
    }
  })().catch((error: unknown) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    next(error);
  });
}

export function closeTrackingStreams(): void {
  for (const stream of activeStreams) stream.end();
}

trackingRouter.get("/orders/:id/track", rateLimit(30, 60, "tracking"), (req, res, next) => {
  try {
    openStream(req, res, next);
  } catch (error) {
    next(error);
  }
});
