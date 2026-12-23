/* global fetch, console, process */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const worker = "tomatofinal-worker-1";
assert.equal(process.env.RUN_ISOLATED_CRASH_TEST, "tomatofinal");
for (const service of ["worker", "api", "redis", "postgres"]) {
  const labels = JSON.parse(docker("inspect", "--format", "{{json .Config.Labels}}", "tomatofinal-" + service + "-1"));
  assert.equal(labels["com.docker.compose.project"], "tomatofinal");
  assert.match(labels["com.docker.compose.project.config_files"], /compose\.audit\.yaml$/);
}
async function api(path, actor, body, headers = {}, port = 13000) {
  const response = await fetch("http://127.0.0.1:" + port + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(actor ? { Authorization: "Bearer " + actor.token } : {}), ...headers },
    body: JSON.stringify(body)
  });
  if (response.status === 429) {
    assert.ok(Number(response.headers.get("Retry-After")) >= 1);
    return 429;
  }
  assert.ok(response.ok, path + " returned " + response.status);
  return response.json();
}
const near = {lat: 25, lng: 72};
const { riders: [r, t], customers: [c], restaurants: [m] } = await api("eval/actors", null,
  { riders: 2, customers: 1, restaurants: 1, near, rider_capacity: 2 }, { "X-Include-Menu": "true" });
const ping = (port) => api("riders/" + t.id + "/location", t, { lat: 29, lng: 72 }, {}, port);
const responses = await Promise.all(Array.from({ length: 72 }, (_, i) => ping(13000 + i % 2)));
const blocked = responses.filter(x => x === 429).length;
assert.ok(blocked >= 10 && blocked <= 12);
await sleep(1200);
assert.ok((await ping(13001)).received);
console.log("Distributed limit and recovery passed", blocked);
await api("riders/" + r.id + "/location", r, near);
const order = await api("orders", c, { restaurant_id: m.id, delivery_location: near,
  items: [{menu_item_id: m.menu_items[0].id, quantity: 1}] }, { "Idempotency-Key": randomUUID() });
await api("payments/mock", c, {order_id: order.id});
const status = status => api("orders/" + order.id + "/status", m, {status, reason: "QA"});
await status("ACCEPTED");
const offers = async () => (await api("riders/" + r.id + "/offers", r)).offers.filter(o => o.order_id === order.id);
docker("kill", "--signal=KILL", worker);
try {
  await status("READY");
  await sleep(700);
  assert.equal((await offers()).length, 0);
} finally {
  docker("start", worker);
}
for (let i=0; i<30 && !(await offers()).length; i++) await sleep(500);
assert.equal((await offers()).length, 1);
assert.equal((await api("riders/me", r)).reserved_count, 1);
await status("CANCELLED");
assert.equal((await api("riders/me", r)).reserved_count, 0);
console.log("Worker crash, durable dispatch recovery and cancellation passed");
