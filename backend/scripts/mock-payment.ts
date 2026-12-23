import "../src/config/load-env";
import { createHmac, randomUUID } from "node:crypto";

export async function sendMockPayment(
  baseUrl: string,
  orderId: string,
  amount: number,
  secret = process.env.PAYMENT_WEBHOOK_SECRET
): Promise<void> {
  if (!secret) throw new Error("PAYMENT_WEBHOOK_SECRET must be set");
  const body = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: "payment.succeeded",
    data: { order_id: orderId, amount }
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  const response = await fetch(new URL("/api/payments/webhook", baseUrl), {
    method: "POST",
    signal: AbortSignal.timeout(12000),
    headers: {
      "content-type": "application/json",
      "X-Signature": `t=${timestamp},v1=${signature}`
    },
    body
  });
  if (!response.ok) throw new Error(`Payment webhook failed (${response.status}): ${await response.text()}`);
}

if (process.argv[1]?.endsWith("mock-payment.ts")) {
  const [baseUrl, orderId, amountText] = process.argv.slice(2);
  if (!baseUrl || !orderId || !amountText || !Number.isInteger(Number(amountText))) {
    throw new Error("Usage: npm run payment:mock -- <base-url> <order-id> <amount-minor>");
  }
  void sendMockPayment(baseUrl, orderId, Number(amountText))
    .then(() => console.info("Mock payment event delivered"))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
