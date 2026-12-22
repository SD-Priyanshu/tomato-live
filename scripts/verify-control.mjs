/* global fetch, process, console, setTimeout */
import assert from "node:assert/strict";
const base = "http://127.0.0.1:13000/api/";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function login(role) {
  const r = await fetch(base + "auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: role + "@tomato.local",
      password: "tomato-demo-123",
    }),
  });
  assert.equal(r.status, 200);
  return (await r.json()).token;
}
const admin = await login("admin");
async function request(path, body, code = 200, token = admin) {
  const r = await fetch(base + "control/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  assert.equal(r.status, code, path + " " + text.slice(0, 110));
  assert.doesNotMatch(text, /Bearer eyJ|"token"\s*:|whsec_|"secret"\s*:/i);
  return JSON.parse(text);
}
const directory = await request("overview", null, 200, "");
assert.ok(directory.enabled);
const config = {
  riders: 4,
  restaurants: 2,
  customers: 3,
  orders: 6,
  duration: 6,
  rate: 1,
  capacity: 2,
  offline: 0,
  ignore: 0,
  lat: 23,
  lng: 72,
};
async function execute(input) {
  const r = await request("runs", input, 202);
  let data;
  for (let i = 0; i < 230; i++) {
    await sleep(750);
    data = await request("runs/" + r.id);
    if (!["RUNNING", "STOPPING"].includes(data.state)) break;
  }
  console.log(
    input.scenario ?? input.config.orders,
    data.state,
    data.evidence,
    data.scenario ? "" : JSON.stringify(data.metrics),
  );
  if (!["PASS", "COMPLETE"].includes(data.state)) {
    console.log(data.feed.slice(-6));
    process.exitCode = 1;
  }
  return data;
}
if (!process.argv[2]) {
  await request("runs", { config }, 401, "");
  await request("runs", { config }, 403, await login("customer"));
  await request("runs", { config: { ...config, riders: 101 } }, 400);
  await request("runs", { scenario: "infrastructure" }, 400);
  const start = await request("runs", { config }, 202);
  await request("runs", { config }, 409);
  await sleep(1600);
  await request("runs/" + start.id + "/stop", {}, 202);
  for (let n = 0; n < 20 && (await request("overview")).active; n++)
    await sleep(400);
  assert.equal((await request("runs/" + start.id)).state, "STOPPED");
  console.log("Access, bounds, overlap, cancellation passed");
  const demo = await execute({ config });
  assert.equal(demo.orders.length, 6);
  assert.equal(demo.fleet.length, 4);
  assert.equal(demo.shops.length, 2);
  const answer = await request("runs/" + demo.id + "/ask", {
    order_id: demo.orders[0].id,
    question: "Where is my order?",
  });
  assert.equal(answer.status, "DELIVERED");
  console.log("Support", answer.mode);
  await request(
    "runs/" + start.id + "/ask",
    { order_id: demo.orders[0].id, question: "Why?" },
    404,
  );
  for (const [scenario] of directory.scenarios) await execute({ scenario });
} else if (process.argv[2] === "load") {
  for (const orders of [200, 300]) {
    const data = await execute({
      config: {
        ...config,
        orders,
        riders: 100,
        customers: 20,
        restaurants: 5,
        duration: orders / 4,
        rate: 4,
        lat: orders === 200 ? 17 : 14,
      },
    });
    assert.equal(data.metrics.delivered, orders);
  }
} else
  for (const scenario of process.argv.slice(2)) await execute({ scenario });
