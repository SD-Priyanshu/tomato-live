/* global process, console, document, innerWidth, localStorage, sessionStorage */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const root = "http://127.0.0.1:15173",
  base = root + "/api/control/demo";
async function verify() {
  const p = await browser.newPage(),
    errors = [];
  p.setDefaultTimeout(16000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (r) => {
    if (r.headers().authorization) errors.push("Authorization sent");
  });
  p.on("response", async (r) => {
    if (r.url().startsWith(base) && r.status() !== 204) {
      const s = await r.text().catch(() => "");
      if (/"token":|eyJhbGci|tomato-demo-123|admin@tomato/.test(s)) errors.push("sensitive response");
    }
  });
  p.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("ERR_FAILED")) console.log(m.text().slice(0, 120));
  });
  await p.route("**/*", (r) => (r.request().url().startsWith(root) ? r.continue() : r.abort()));
  const click = (name) => p.getByRole("button", { name, exact: true }).click();
  await p.goto(root);
  assert.equal(await p.locator("nav button").count(), 3);
  const script = await p.locator('script[type="module"]').getAttribute("src");
  const bundle = await (await p.request.get(root + script)).text();
  assert.doesNotMatch(
    bundle,
    /admin@tomato|tomato-demo-123|PAYMENT_WEBHOOK_SECRET|JWT_SECRET|tomato-live-session/,
  );
  assert.equal(await p.locator('input[type="password"]').count(), 0);
  assert.equal((await p.request.get(root + "/docs")).status(), 200);
  for (const [label, value] of Object.entries({
    Riders: 5,
    Restaurants: 3,
    Customers: 2,
    Orders: 8,
    "Duration (seconds)": 12,
    "Rider capacity": 2,
  }))
    await p.getByLabel(label, { exact: true }).fill(String(value));
  const headers = { Origin: root, "X-Tomato-Demo": "1" };
  const other = await browser.newContext();
  assert.equal(
    (await other.request.post(base + "/runs", { headers, data: { scenario: "race" } })).status(),
    401,
  );
  assert.equal(
    (
      await other.request.post(base + "/session", { headers: { ...headers, Origin: "https://example.org" } })
    ).status(),
    403,
  );
  assert.equal((await other.request.post(base + "/session", { headers })).status(), 204);
  assert.equal(
    (await other.request.post(root + "/api/control/runs", { data: { scenario: "race" } })).status(),
    401,
  );
  assert.equal(
    (await other.request.post(base + "/runs", { headers, data: { scenario: "shutdown" } })).status(),
    400,
  );
  const config = {
    riders: 5,
    orders: 301,
    customers: 10,
    restaurants: 1,
    capacity: 2,
    duration: 100,
    rate: 4,
    offline: 0,
    ignore: 0,
    lat: 28.6139,
    lng: 77.209,
  };
  assert.equal((await other.request.post(base + "/runs", { headers, data: { config } })).status(), 400);
  assert(
    (await other.cookies()).some(
      (c) =>
        c.name === "tomato_demo" && c.httpOnly && c.sameSite === "Strict" && c.path === "/api/control/demo",
    ),
  );
  console.log("Session, origin, admin and scenario guards OK");
  const start = async () => {
    const response = p.waitForResponse((r) => r.url() === base + "/runs");
    await click("Start Simulation");
    const r = await response;
    assert.equal(r.status(), 202);
    return (await r.json()).id;
  };
  const id = await start(),
    path = base + "/runs/" + id;
  assert.equal((await other.request.get(path, { headers })).status(), 404);
  assert.equal((await other.request.post(path + "/stop", { headers })).status(), 404);
  await p.locator(".leaflet-overlay-pane path").first().waitFor();
  await p.locator("li").filter({ hasText: "placed successfully" }).first().waitFor();
  await p.getByText("Complete", { exact: true }).waitFor({ timeout: 90000 });
  const data = await (await p.request.get(path, { headers })).json();
  console.log(
    "Completed",
    data.metrics.delivered,
    "orders, p95",
    data.metrics.dispatch.p95,
    "ms, SSE",
    data.streams,
  );
  assert.equal(data.metrics.delivered, 8);
  assert.equal(
    (
      await other.request.post(path + "/ask", {
        headers,
        data: { order_id: data.orders[0].id, question: "Status?" },
      })
    ).status(),
    404,
  );
  assert.equal(
    (
      await p.request.post(path + "/ask", {
        headers,
        data: { order_id: data.orders[0].customerId, question: "Status?" },
      })
    ).status(),
    404,
  );
  assert.equal(data.metrics.paid, 8);
  assert.equal(data.metrics.picked, 8);
  assert.equal(data.metrics.assigned, 8);
  await p.locator("li").filter({ hasText: "accepted Order" }).first().waitFor();
  await p.locator("li").filter({ hasText: "delivered successfully" }).first().waitFor();
  await p.locator("li").filter({ hasText: "Payment confirmed" }).first().waitFor();
  assert(data.streams > 0 && data.orders.every((o) => o.assignment.releasedAt));
  assert.equal(data.metrics.violations + data.metrics.duplicates, 0);
  assert.equal(await p.locator("pre").isVisible(), false);
  await p.getByText("Technical Details").click();
  await p.locator("pre").waitFor();
  await click("AI Support");
  await p.locator("select").selectOption({ index: 2 });
  await p.getByLabel("Your question").fill("Has my payment cleared and where is my rider?");
  const response = p.waitForResponse((r) => r.url() === path + "/ask");
  await click("Ask about order");
  const support = await response;
  assert.equal(support.status(), 200);
  const reply = await support.json();
  assert.equal(reply.order_id, await p.locator("select").inputValue());
  assert.equal(reply.status, "DELIVERED");
  assert.equal(reply.eta_seconds, 0);
  assert.equal(reply.delay_reason, "NO_DELAY");
  assert.match(reply.answer, /payment status: paid/i);
  assert.match(reply.answer, /rider location is unavailable/i);
  await p.locator("aside").waitFor();
  assert.equal(await p.locator("aside p").innerText(), reply.answer);
  if (process.env.SUPPORT_ONLY === "1") {
    assert.equal(reply.mode, "fallback");
    assert.match(await p.locator("aside b").innerText(), /fallback/i);
    assert.deepEqual(errors, []);
    console.log("Verified fallback for simulated order", reply.order_id);
    return;
  }
  assert.match(await p.locator("aside").innerText(), /delivered/i);
  await click("Simulation");
  await start();
  await click("Stop Simulation");
  await p.getByText("Stopped", { exact: true }).waitFor({ timeout: 60000 });
  await p.setViewportSize({ width: 390, height: 844 });
  assert(
    await p.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        localStorage.length === 0 &&
        sessionStorage.length === 0 &&
        !document.cookie,
    ),
  );
  console.log("Stop, mobile and storage OK");
  await click("Test Scenarios");
  await p.locator('[data-test="race"]').waitFor();
  const cards = await p.locator("[data-test]").all();
  assert.equal(cards.length, 21);
  for (const card of cards) {
    const key = await card.getAttribute("data-test");
    if (process.argv.includes("quick") && !["race", "replay"].includes(key)) continue;
    await card.getByRole("button", { name: "Run Test" }).click();
    await card.locator("[data-state=PASS],[data-state=FAIL]").waitFor({ timeout: 120000 });
    console.log(key, await card.locator("[data-state]").innerText());
    assert.equal(await card.locator("[data-state]").innerText(), "Passed");
  }
  assert.deepEqual(errors, []);
  console.log("Browser checks passed");
}
try {
  await verify();
} finally {
  await browser.close();
}
