// Node 22+. Creates one persistent synthetic delivery. Run once from the repo root:
// node .\backend\scripts\verify-production.mjs
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const base = "https://tomato-live.duckdns.org/api";
const deadline = AbortSignal.timeout(120_000);
const stream = new AbortController();
let stage = "HTTPS configuration";

class VerificationError extends Error {}
function check(ok, reason) {
  if (!ok) throw new VerificationError(reason);
}
function pass() {
  console.log("PASS", stage);
}

async function api(path, actor, data, expected = 200, headers = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000)]),
    headers: {
      ...(actor && { Authorization: "Bearer " + actor.token }),
      ...(body && { "Content-Type": "application/json" }),
      ...headers,
    },
    body,
  });
  check(response.status === expected, `HTTP ${response.status}, expected ${expected}`);
  return response.json();
}

async function* events(path, customer) {
  const response = await fetch(base + path + "/track", {
    headers: { Authorization: "Bearer " + customer.token, Accept: "text/event-stream" },
    redirect: "error",
    signal: AbortSignal.any([deadline, stream.signal, AbortSignal.timeout(55_000)]),
  });
  check(response.status === 200, "SSE HTTP " + response.status);
  check(/^text\/event-stream\b/i.test(response.headers.get("content-type")), "Expected SSE content type");
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const name = frame.match(/^event: *(.*)$/m)?.[1];
      const data = [...frame.matchAll(/^data: *(.*)$/gm)].map(match => match[1]);
      if (data.length) yield { name, value: JSON.parse(data.join("\n")) };
    }
  }
  throw new VerificationError("SSE closed early");
}

async function waitForEvent(feed, id, name, matches) {
  const timer = setTimeout(() => stream.abort(), 12_000);
  try {
    while (true) {
      const { value: event } = await feed.next();
      check(event.value.order_id === id, "Unexpected order in SSE");
      if (event.name === name && matches(event.value)) return;
    }
  } finally {
    clearTimeout(timer);
  }
}

async function verify() {
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "TLS verification disabled");
  stage = "Evaluator actors and JWT issuance";
  // Random offshore coordinates away from the usual India simulation centers.
  const near = { lat: -randomInt(100000, 300000) / 10000, lng: randomInt(650000, 900000) / 10000 };
  const actors = await api("/eval/actors", null, {
    near, riders: 1, restaurants: 1, customers: 1, rider_capacity: 1,
  }, 201, { "X-Include-Menu": "true" });
  const [customer, shop, rider] = [actors.customers, actors.restaurants, actors.riders].map(group => {
    check(group?.length === 1 && group[0].id && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(group[0].token),
      "Expected one actor with a JWT per role");
    return group[0];
  });
  const item = shop.menu_items?.[0];
  check(item?.id && item.price_minor > 0, "Missing fixture menu");
  pass();

  stage = "Customer JWT authentication";
  await api("/orders", null, undefined, 401);
  await api("/orders", customer);
  pass();

  stage = "Create one order";
  const create = () => api("/orders", customer, {
    restaurant_id: shop.id, delivery_location: near,
    items: [{ menu_item_id: item.id, quantity: 1 }],
  }, 201, { "Idempotency-Key": key });
  const key = randomUUID();
  const order = await create();
  const { id, total } = order;
  check(id && order.status === "PLACED" && total === item.price_minor, "Unexpected order or total");
  const path = "/orders/" + id;
  pass();
  stage = "Idempotency replay";
  check(isDeepStrictEqual(await create(), order), "Replayed order differs");
  pass();

  stage = "Signed competition webhook";
  const raw = JSON.stringify({
    id: randomUUID(), type: "payment.succeeded", data: { order_id: id, amount: total },
  });
  const t = Math.floor(Date.now() / 1000);
  // Public competition fixture from PROBLEM_STATEMENT.md.
  const mac = createHmac("sha256", "whsec_aiopen_r2_test").update(t + "." + raw).digest("hex");
  const pay = () => api("/payments/webhook", null, raw, 200, { "X-Signature": `t=${t},v1=${mac}` });
  check((await pay()).result === "processed", "Payment was not processed");
  pass();
  stage = "Webhook replay protection";
  check((await pay()).result === "already_processed", "Expected duplicate acknowledgement");
  check((await api(path, customer)).payment_status === "PAID", "Payment missing");
  pass();

  async function transition(actor, status) {
    stage = "Order transition to " + status;
    const result = await api(path + "/status", actor, { status });
    check(result.id === id && result.status === status, "Unexpected transition result");
    pass();
  }
  const riderPath = "/riders/" + rider.id;
  async function ping(point) {
    const result = await api(riderPath + "/location", rider, point);
    check(result.received === true, "Location unacknowledged");
  }
  // First evaluator restaurant offset in auth/router.ts.
  const pickup = { lat: near.lat - 0.002, lng: near.lng - 0.001 };
  await transition(shop, "ACCEPTED");
  stage = "Rider JWT and location";
  await ping(pickup);
  pass();
  await transition(shop, "READY");

  stage = "Dispatch to synthetic rider";
  const offers = riderPath + "/offers";
  const until = Date.now() + 25_000;
  let refresh = Date.now() + 5000;
  let offer;
  while (Date.now() < until) {
    offer = (await api(offers, rider)).offers.find(row => row.order_id === id);
    if (offer) break;
    if (Date.now() >= refresh) {
      await ping(pickup);
      refresh = Date.now() + 5000;
    }
    await sleep(800);
  }
  check(offer?.offer_id, "No matching offer within dispatch window");
  pass();
  stage = "Offer acceptance";
  const accepted = await api(offers + "/" + offer.offer_id + "/accept", rider, {});
  check(accepted.order_id === id && accepted.rider_id === rider.id && accepted.status === "READY",
    "Unexpected assignment");
  pass();

  stage = "Public HTTPS SSE assignment snapshot";
  const feed = events(path, customer);
  await waitForEvent(feed, id, "snapshot", e => e.status === "READY" && e.rider_id === rider.id);
  pass();
  await transition(rider, "PICKED_UP");
  stage = "Live SSE pickup";
  await waitForEvent(feed, id, "status", e => e.status === "PICKED_UP");
  pass();
  stage = "Live SSE rider movement";
  await ping(near);
  await waitForEvent(feed, id, "rider_location",
    e => e.rider_id === rider.id && e.lat === near.lat && e.lng === near.lng);
  pass();
  await transition(rider, "DELIVERED");
  stage = "Live SSE delivery";
  await waitForEvent(feed, id, "delivered", e => e.status === "DELIVERED");
  pass();
  await feed.return();

  stage = "Authorized customer order retrieval";
  const final = await api(path, customer);
  check(final.id === id && final.status === "DELIVERED" && final.payment_status === "PAID"
    && final.total === total, "Final order mismatch");
  pass();
  stage = "Grounded AI support fallback";
  const support = await api("/support/ask", customer, { order_id: id, question: "Where is my order?" });
  check(support.mode === "fallback", "Support did not use fallback mode");
  check(support.order_id === id && support.status === final.status && support.eta_seconds === 0
    && support.delay_reason === "NO_DELAY" && /^Your order is delivered\./i.test(support.answer),
    "Fallback disagrees with delivered order");
  pass();
}

try {
  await verify();
  console.log("PASS Tomato Live production HTTPS verification");
} catch (error) {
  // Never print response bodies, tokens, signatures, or raw exception messages.
  const reason = error instanceof VerificationError ? error.message
    : deadline.aborted || stream.signal.aborted || ["TimeoutError", "AbortError"].includes(error.name)
      ? "Timed out" : "Request failed or invalid response";
  console.error("FAIL", stage, "-", reason);
  process.exitCode = 1;
} finally {
  stream.abort();
}
