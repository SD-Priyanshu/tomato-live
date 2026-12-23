import { createHash } from "node:crypto";
import { OrderStatus, PaymentStatus, Prisma, Role } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { authenticate } from "../../middleware/auth";
import { rateLimit, RATE_LIMITS_PER_MINUTE } from "../../middleware/rate-limit";

const orderInput = z.object({
  restaurant_id: z.string().uuid(),
  items: z.array(z.object({ menu_item_id: z.string().uuid(), quantity: z.number().int().min(1).max(50) })).min(1).max(30),
  delivery_location: z.object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180)
  })
}).superRefine((value, context) => {
  const ids = value.items.map((item) => item.menu_item_id);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: "custom", path: ["items"], message: "Each menu item may appear only once" });
  }
});
const idParams = z.object({ id: z.string().uuid() });

function routeStops(value: Prisma.JsonValue): Array<{ order_id: string; type: "PICKUP" | "DROPOFF"; lat: number; lng: number }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || Array.isArray(item) || typeof item !== "object") return [];
    const row = item as Record<string, Prisma.JsonValue>;
    if (typeof row.order_id !== "string" || (row.type !== "PICKUP" && row.type !== "DROPOFF")
      || typeof row.lat !== "number" || typeof row.lng !== "number") return [];
    return [{ order_id: row.order_id, type: row.type, lat: row.lat, lng: row.lng }];
  });
}

export const ordersRouter = Router();
ordersRouter.use(authenticate);

ordersRouter.get("/", rateLimit(300, 60, "order-list"), async (req, res) => {
  const actor = req.actor!;
  let where: Prisma.OrderWhereInput;
  if (actor.role === Role.CUSTOMER) {
    where = { customerId: actor.id };
  } else if (actor.role === Role.RESTAURANT) {
    where = { restaurant: { ownerId: actor.id } };
  } else if (actor.role === Role.RIDER) {
    const rider = await prisma.rider.findUnique({ where: { userId: actor.id }, select: { id: true } });
    where = { assignedRiderId: rider?.id ?? "00000000-0000-0000-0000-000000000000" };
  } else {
    where = {};
  }
  const orders = await prisma.order.findMany({
    where,
    take: 100,
    orderBy: { createdAt: "desc" },
    include: {
      restaurant: { select: { id: true, name: true, lat: true, lng: true } },
      orderItems: { include: { menuItem: { select: { name: true } } } },
      assignment: { select: { riderId: true, assignedAt: true, releasedAt: true } }
    }
  });
  res.json({
    orders: orders.map((order) => ({
      id: order.id,
      status: order.status,
      payment_status: order.paymentStatus,
      total: order.total,
      version: order.version,
      created_at: order.createdAt.toISOString(),
      updated_at: order.updatedAt.toISOString(),
      restaurant: {
        id: order.restaurant.id,
        name: order.restaurant.name,
        location: { lat: order.restaurant.lat, lng: order.restaurant.lng }
      },
      items: order.orderItems.map((item) => ({
        menu_item_id: item.menuItemId,
        name: item.menuItem.name,
        quantity: item.quantity,
        price_minor: item.priceMinor
      })),
      delivery_location: { lat: order.deliveryLat, lng: order.deliveryLng },
      assigned_rider_id: order.assignedRiderId,
      assignment: order.assignment
        ? { rider_id: order.assignment.riderId, assigned_at: order.assignment.assignedAt.toISOString() }
        : null
    }))
  });
});

ordersRouter.post("/", rateLimit(RATE_LIMITS_PER_MINUTE.orderCreation, 60, "orders"), async (req, res) => {
  if (req.actor?.role !== Role.CUSTOMER) throw new AppError(403, "FORBIDDEN", "Customers only");
  const key = z.string().min(1).max(128).parse(req.header("Idempotency-Key"));
  const input = orderInput.parse(req.body);
  const normalized = {
    restaurant_id: input.restaurant_id,
    items: [...input.items].sort((a, b) => a.menu_item_id.localeCompare(b.menu_item_id)),
    delivery_location: input.delivery_location
  };
  const requestHash = createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
  const previous = await prisma.idempotencyKey.findUnique({
    where: { customerId_key: { customerId: req.actor.id, key } }
  });
  if (previous) {
    if (previous.requestHash !== requestHash) throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used with a different request");
    res.status(previous.responseStatus).json(previous.responseBody);
    return;
  }

  const menuItems = await prisma.menuItem.findMany({
    where: {
      restaurantId: input.restaurant_id,
      active: true,
      id: { in: input.items.map((item) => item.menu_item_id) }
    }
  });
  if (menuItems.length !== new Set(input.items.map((item) => item.menu_item_id)).size) {
    throw new AppError(400, "INVALID_MENU_ITEMS", "Every item must be active and belong to the selected restaurant");
  }
  const byId = new Map(menuItems.map((item) => [item.id, item]));
  const total = input.items.reduce((sum, item) => sum + (byId.get(item.menu_item_id)?.priceMinor ?? 0) * item.quantity, 0);
  if (!Number.isSafeInteger(total) || total > 2_147_483_647) {
    throw new AppError(400, "INVALID_TOTAL", "Order total exceeds the supported integer amount");
  }
  try {
    const order = await prisma.$transaction(async (tx) => {
      const restaurant = await tx.restaurant.findUnique({ where: { id: input.restaurant_id } });
      if (!restaurant) throw new AppError(404, "RESTAURANT_NOT_FOUND", "Restaurant not found");
      const created = await tx.order.create({
        data: {
          customerId: req.actor!.id,
          restaurantId: restaurant.id,
          total,
          deliveryLat: input.delivery_location.lat,
          deliveryLng: input.delivery_location.lng,
          orderItems: {
            create: input.items.map((item) => ({
              menuItemId: item.menu_item_id,
              quantity: item.quantity,
              priceMinor: byId.get(item.menu_item_id)!.priceMinor
            }))
          }
        }
      });
      const response = { id: created.id, status: created.status, total: created.total };
      await tx.idempotencyKey.create({
        data: {
          customerId: req.actor!.id, key, requestHash, responseBody: response, responseStatus: 201
        }
      });
      await tx.orderEvent.create({
        data: { orderId: created.id, version: created.version, eventType: "ORDER_PLACED", payload: response }
      });
      await tx.outbox.create({
        data: { type: "ORDER_PLACED", payload: { order_id: created.id, customer_id: req.actor!.id } }
      });
      return response;
    }, { isolationLevel: "ReadCommitted" });
    res.status(201).json(order);
  } catch (error) {
    const replay = await prisma.idempotencyKey.findUnique({
      where: { customerId_key: { customerId: req.actor.id, key } }
    });
    if (replay) {
      if (replay.requestHash !== requestHash) throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Idempotency key was already used with a different request");
      res.status(replay.responseStatus).json(replay.responseBody);
      return;
    }
    throw error;
  }
});

ordersRouter.get("/:id", rateLimit(300, 60, "order-read"), async (req, res) => {
  const { id } = idParams.parse(req.params);
  const order = await prisma.order.findUnique({
    where: { id },
    include: { restaurant: true, assignment: { include: { rider: true } } }
  });
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  const actor = req.actor!;
  const allowed = actor.role === Role.ADMIN
    || (actor.role === Role.CUSTOMER && order.customerId === actor.id)
    || (actor.role === Role.RESTAURANT && order.restaurant.ownerId === actor.id)
    || (actor.role === Role.RIDER && order.assignment?.rider.userId === actor.id);
  if (!allowed) throw new AppError(403, "FORBIDDEN", "You cannot access this order");
  res.json({ id: order.id, status: order.status, total: order.total, payment_status: order.paymentStatus, version: order.version });
});

const nextStatus = z.object({ status: z.nativeEnum(OrderStatus), reason: z.string().trim().min(1).max(500).optional() });
ordersRouter.post("/:id/status", async (req, res) => {
  const { id } = idParams.parse(req.params);
  const body = nextStatus.parse(req.body);
  const actor = req.actor!;
  const result = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM orders WHERE id = ${id}::uuid FOR UPDATE`;
    if (!locked.length) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    const order = await tx.order.findUnique({
      where: { id },
      include: { restaurant: true, assignment: { include: { rider: true } } }
    });
    if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
    const isAdmin = actor.role === Role.ADMIN;
    const isCustomerOwner = actor.role === Role.CUSTOMER && order.customerId === actor.id;
    const isRestaurantOwner = actor.role === Role.RESTAURANT && order.restaurant.ownerId === actor.id;
    const isAssignedRider = actor.role === Role.RIDER && order.assignment?.rider.userId === actor.id;
    if (!(isAdmin || isCustomerOwner || isRestaurantOwner || isAssignedRider)) {
      throw new AppError(403, "FORBIDDEN", "You cannot change this order");
    }
    if (order.status === body.status) return order;
    if (body.status === OrderStatus.CANCELLED && (isRestaurantOwner || isAdmin) && !body.reason) {
      throw new AppError(400, "CANCELLATION_REASON_REQUIRED", "Restaurant and admin cancellations require a reason");
    }
    const valid =
      (body.status === OrderStatus.ACCEPTED && (isRestaurantOwner || isAdmin) && order.status === OrderStatus.PLACED && order.paymentStatus === PaymentStatus.PAID)
      || (body.status === OrderStatus.READY && (isRestaurantOwner || isAdmin) && order.status === OrderStatus.ACCEPTED)
      || (body.status === OrderStatus.PICKED_UP && (isAssignedRider || isAdmin) && order.status === OrderStatus.READY && Boolean(order.assignment))
      || (body.status === OrderStatus.DELIVERED && (isAssignedRider || isAdmin) && order.status === OrderStatus.PICKED_UP)
      || (body.status === OrderStatus.CANCELLED && (
        (isCustomerOwner && order.status === OrderStatus.PLACED)
        || ((isRestaurantOwner || isAdmin) && (
          order.status === OrderStatus.PLACED || order.status === OrderStatus.ACCEPTED || order.status === OrderStatus.READY
        ))
      ));
    if (!valid) {
      throw new AppError(409, "INVALID_TRANSITION", `Order cannot move from ${order.status} to ${body.status}`);
    }

    const isTerminal = body.status === OrderStatus.CANCELLED || body.status === OrderStatus.DELIVERED;
    const pendingOffers = isTerminal
      ? await tx.offer.findMany({ where: { orderId: id, state: "PENDING" }, select: { id: true, riderId: true } })
      : [];
    const riderIds = new Set<string>();
    if (order.assignment && !order.assignment.releasedAt
      && (isTerminal || body.status === OrderStatus.PICKED_UP)) {
      riderIds.add(order.assignment.riderId);
    }
    for (const offer of pendingOffers) riderIds.add(offer.riderId);
    for (const riderId of [...riderIds].sort()) {
      await tx.$queryRaw`SELECT id FROM riders WHERE id = ${riderId}::uuid FOR UPDATE`;
    }
    if (isTerminal) {
      for (const offer of [...pendingOffers].sort((a, b) => a.id.localeCompare(b.id))) {
        await tx.$queryRaw`SELECT id FROM offers WHERE id = ${offer.id}::uuid FOR UPDATE`;
      }
      if (order.assignment && !order.assignment.releasedAt) {
        await tx.assignment.update({ where: { orderId: id }, data: { releasedAt: new Date() } });
        await tx.rider.update({
          where: { id: order.assignment.riderId },
          data: { activeCount: { decrement: 1 } }
        });
      }
      for (const offer of pendingOffers) {
        await tx.offer.update({ where: { id: offer.id }, data: { state: "REVOKED" } });
        await tx.rider.update({ where: { id: offer.riderId }, data: { reservedCount: { decrement: 1 } } });
      }
    }
    if (order.assignment && !order.assignment.releasedAt
      && (body.status === OrderStatus.PICKED_UP || body.status === OrderStatus.DELIVERED || body.status === OrderStatus.CANCELLED)) {
      const plan = await tx.routePlan.findUnique({ where: { riderId: order.assignment.riderId } });
      if (plan) {
        const remainingStops = routeStops(plan.stops).filter((stop) => body.status === OrderStatus.PICKED_UP
          ? !(stop.order_id === id && stop.type === "PICKUP")
          : stop.order_id !== id);
        if (remainingStops.length) {
          await tx.routePlan.update({
            where: { riderId: order.assignment.riderId },
            data: { stops: remainingStops as Prisma.InputJsonValue, version: { increment: 1 } }
          });
        } else {
          await tx.routePlan.delete({ where: { riderId: order.assignment.riderId } });
        }
      }
    }
    const updated = await tx.order.update({
      where: { id },
      data: {
        status: body.status,
        version: { increment: 1 },
        ...(body.status === OrderStatus.CANCELLED && order.paymentStatus === PaymentStatus.PAID
          ? { paymentStatus: PaymentStatus.REFUND_PENDING }
          : {})
      }
    });
    const event = {
      order_id: id,
      status: updated.status,
      payment_status: updated.paymentStatus,
      version: updated.version,
      reason: body.reason
    };
    await tx.orderEvent.create({
      data: { orderId: id, version: updated.version, eventType: `STATUS_${updated.status}`, payload: event }
    });
    await tx.outbox.create({
      data: {
        type: "ORDER_EVENT",
        payload: isTerminal ? { ...event, rider_ids: [...riderIds] } : event
      }
    });
    if (body.status === OrderStatus.READY) {
      await tx.outbox.create({
        data: { type: "DISPATCH_REQUESTED", payload: { order_id: id, version: updated.version } }
      });
    }
    return updated;
  }, { isolationLevel: "ReadCommitted" });
  res.json({ id: result.id, status: result.status, total: result.total });
});
