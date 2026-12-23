import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { OrderStatus, PaymentStatus, Role } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { AppError } from "../../errors/app-error";
import { prisma } from "../../infra/db/prisma";
import { authenticate } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rate-limit";

export const paymentsRouter = Router();

const webhookBody = z.object({
  id: z.string().min(1).max(200),
  type: z.string().min(1).max(100),
  data: z.object({ order_id: z.string().uuid(), amount: z.number().int().nonnegative() })
});

async function applyPaymentEvent(event: z.infer<typeof webhookBody>, raw: Buffer): Promise<string> {
  const payloadHash = createHash("sha256").update(raw).digest("hex");
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM orders WHERE id = ${event.data.order_id}::uuid FOR UPDATE
      `;
      if (!locked.length) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      const order = await tx.order.findUnique({ where: { id: event.data.order_id } });
      if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      if (event.data.amount !== order.total) {
        throw new AppError(409, "PAYMENT_AMOUNT_MISMATCH", "Payment amount does not match order total");
      }
      let result: string;
      if (order.status === OrderStatus.CANCELLED) {
        if (order.paymentStatus !== PaymentStatus.REFUND_PENDING && order.paymentStatus !== PaymentStatus.REFUNDED) {
          const updated = await tx.order.update({
            where: { id: order.id },
            data: { paymentStatus: PaymentStatus.REFUND_PENDING, version: { increment: 1 } }
          });
          await tx.orderEvent.create({
            data: { orderId: order.id, version: updated.version, eventType: "REFUND_REQUIRED", payload: { order_id: order.id } }
          });
          await tx.outbox.create({
            data: { type: "ORDER_EVENT", payload: { order_id: order.id, payment_status: "REFUND_PENDING", version: updated.version } }
          });
        }
        result = "refund_required";
      } else if (order.paymentStatus === PaymentStatus.PAID) {
        result = "already_paid";
      } else {
        await tx.order.update({ where: { id: order.id }, data: { paymentStatus: PaymentStatus.PAID } });
        result = "processed";
      }
      await tx.paymentEvent.create({
        data: {
          providerEventId: event.id,
          payloadHash,
          payload: JSON.parse(raw.toString("utf8")),
          result
        }
      });
      if (result === "processed") {
        const version = order.version + 1;
        await tx.order.update({ where: { id: order.id }, data: { version } });
        await tx.orderEvent.create({
          data: { orderId: order.id, version, eventType: "PAYMENT_PAID", payload: { order_id: order.id } }
        });
        await tx.outbox.create({
          data: { type: "PAYMENT_PAID", payload: { order_id: order.id, version } }
        });
      }
      return result;
    }, { isolationLevel: "ReadCommitted" });
  } catch (error) {
    const existing = await prisma.paymentEvent.findUnique({ where: { providerEventId: event.id } });
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        throw new AppError(409, "PAYMENT_EVENT_CONFLICT", "Event ID was replayed with different content");
      }
      return "already_processed";
    }
    throw error;
  }
}

async function processSignedWebhook(raw: unknown, signature: string): Promise<string> {
  if (!Buffer.isBuffer(raw) || raw.length > 64 * 1024) {
    throw new AppError(400, "INVALID_WEBHOOK", "Webhook body must be valid JSON within size limit");
  }
  const match = /^t=(\d{1,12}),v1=([a-fA-F0-9]{64})$/.exec(signature);
  if (!match) throw new AppError(401, "INVALID_SIGNATURE", "Malformed webhook signature");
  const timestampText = match[1]!;
  const provided = Buffer.from(match[2]!, "hex");
  const timestamp = Number(timestampText);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > env.WEBHOOK_TOLERANCE_SECONDS) {
    throw new AppError(401, "STALE_SIGNATURE", "Webhook timestamp is outside the allowed tolerance");
  }
  const expected = createHmac("sha256", env.PAYMENT_WEBHOOK_SECRET)
    .update(`${timestampText}.`)
    .update(raw)
    .digest();
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw new AppError(401, "INVALID_SIGNATURE", "Webhook signature verification failed");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new AppError(400, "INVALID_WEBHOOK", "Webhook body is not valid JSON");
  }
  const event = webhookBody.parse(parsed);
  if (event.type !== "payment.succeeded") {
    throw new AppError(400, "UNSUPPORTED_EVENT", "Unsupported payment event type");
  }
  return applyPaymentEvent(event, raw);
}

paymentsRouter.post("/payments/webhook", async (req, res) => {
  const outcome = await processSignedWebhook(req.body, req.header("X-Signature") ?? "");
  res.status(200).json({ received: true, result: outcome });
});

paymentsRouter.post("/payments/mock", authenticate, rateLimit(10, 60, "mock-payment"), async (req, res) => {
  if (env.NODE_ENV === "production") throw new AppError(404, "NOT_FOUND", "Route not found");
  if (req.actor?.role !== Role.CUSTOMER) throw new AppError(403, "FORBIDDEN", "Customers only");
  const input = z.object({ order_id: z.string().uuid() }).parse(req.body);
  const order = await prisma.order.findUnique({
    where: { id: input.order_id },
    select: { customerId: true, total: true }
  });
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
  if (order.customerId !== req.actor.id) throw new AppError(403, "FORBIDDEN", "You cannot pay for this order");
  const event = {
    id: `mock_${input.order_id}`,
    type: "payment.succeeded",
    data: { order_id: input.order_id, amount: order.total }
  };
  const raw = Buffer.from(JSON.stringify(event));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const digest = createHmac("sha256", env.PAYMENT_WEBHOOK_SECRET)
    .update(`${timestamp}.`)
    .update(raw)
    .digest("hex");
  const outcome = await processSignedWebhook(raw, `t=${timestamp},v1=${digest}`);
  res.status(200).json({ received: true, result: outcome, mode: "mock" });
});
