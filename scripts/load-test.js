import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Trend } from "k6/metrics";
import { hmac } from "k6/crypto";

const API = __ENV.BASE_URL || "http://localhost:3000";
const SECRET = __ENV.PAYMENT_WEBHOOK_SECRET;
const orderLatency = new Trend("order_workflow_ms");
const created = new Counter("orders_created");
const delivered = new Counter("orders_delivered");
const failures = new Counter("workflow_failures");

export const options = {
  scenarios: {
    riders: {
      executor: "constant-vus",
      vus: 100,
      duration: "120s",
      exec: "riderLoop"
    },
    orders: {
      executor: "constant-arrival-rate",
      rate: 5,
      timeUnit: "2s",
      duration: "120s",
      preAllocatedVUs: 20,
      maxVUs: 50,
      exec: "orderWorkflow"
    }
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000", "p(99)<5000"],
    workflow_failures: ["count<10"]
  }
};

export function setup() {
  if (!SECRET) throw new Error("Set PAYMENT_WEBHOOK_SECRET to the configured test secret.");
  const response = http.post(`${API}/api/eval/actors`, JSON.stringify({
    riders: 100, restaurants: 5, customers: 20,
    near: { lat: 28.6139, lng: 77.209 }, rider_capacity: 2
  }), { headers: { "Content-Type": "application/json", "X-Include-Menu": "true" } });
  check(response, { "evaluation actors created": (res) => res.status === 201 });
  if (response.status !== 201) throw new Error(`Actor hook failed: ${response.status} ${response.body}`);
  return JSON.parse(response.body);
}

export function riderLoop(actors) {
  const rider = actors.riders[(__VU - 1) % actors.riders.length];
  const token = { Authorization: `Bearer ${rider.token}`, "Content-Type": "application/json" };
  const point = JSON.stringify({ lat: 28.6139, lng: 77.209 });
  const ping = http.post(`${API}/api/riders/${rider.id}/location`, point, { headers: token });
  check(ping, { "rider location accepted": (res) => res.status === 200 });
  const offers = http.get(`${API}/api/riders/${rider.id}/offers`, { headers: token });
  if (offers.status === 200) {
    for (const offer of JSON.parse(offers.body).offers) {
      const accepted = http.post(`${API}/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, null, { headers: token });
      if (accepted.status === 200) {
        const pickedUp = http.post(`${API}/api/orders/${offer.order_id}/status`, JSON.stringify({ status: "PICKED_UP" }), { headers: token });
        const deliveredOrder = http.post(`${API}/api/orders/${offer.order_id}/status`, JSON.stringify({ status: "DELIVERED" }), { headers: token });
        if (pickedUp.status === 200 && deliveredOrder.status === 200) delivered.add(1);
        else failures.add(1);
      }
    }
  }
  sleep(5);
}

export function orderWorkflow(actors) {
  const started = Date.now();
  const index = (__VU + __ITER) % actors.customers.length;
  const customer = actors.customers[index];
  const restaurant = actors.restaurants[(__VU + __ITER) % actors.restaurants.length];
  const item = restaurant.menu_items[0];
  const key = `k6-${__VU}-${__ITER}-${Date.now()}`;
  const create = http.post(`${API}/api/orders`, JSON.stringify({
    restaurant_id: restaurant.id,
    items: [{ menu_item_id: item.id, quantity: 1 }],
    delivery_location: { lat: 28.615, lng: 77.211 }
  }), {
    headers: { Authorization: `Bearer ${customer.token}`, "Content-Type": "application/json", "Idempotency-Key": key }
  });
  if (create.status !== 201) {
    failures.add(1);
    return;
  }
  created.add(1);
  const order = JSON.parse(create.body);
  const raw = JSON.stringify({
    id: `k6-${__VU}-${__ITER}`,
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total }
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = hmac("sha256", SECRET, `${timestamp}.${raw}`, "hex");
  const payment = http.post(`${API}/api/payments/webhook`, raw, {
    headers: { "Content-Type": "application/json", "X-Signature": `t=${timestamp},v1=${signature}` }
  });
  const accepted = http.post(`${API}/api/orders/${order.id}/status`, JSON.stringify({ status: "ACCEPTED" }), {
    headers: { Authorization: `Bearer ${restaurant.token}`, "Content-Type": "application/json" }
  });
  const ready = http.post(`${API}/api/orders/${order.id}/status`, JSON.stringify({ status: "READY" }), {
    headers: { Authorization: `Bearer ${restaurant.token}`, "Content-Type": "application/json" }
  });
  if (payment.status !== 200 || accepted.status !== 200 || ready.status !== 200) failures.add(1);
  orderLatency.add(Date.now() - started);
}
