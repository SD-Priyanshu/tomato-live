import express from "express";
import request from "supertest";
import { Role } from "@prisma/client";
import { vi, expect, it, beforeEach, afterEach } from "vitest";
import { signToken } from "../../src/middleware/auth";
import { errorHandler } from "../../src/middleware/errors";
import { supportRouter, supportTools } from "../../src/modules/support/router";
import { env } from "../../src/config/env";

const db = vi.hoisted(() => ({
  order: vi.fn(), seen: vi.fn(), limit: vi.fn(), provider: vi.fn()
}));
vi.mock("../../src/config/env", () => ({ env: {
  JWT_SECRET: "local-unit-test-secret", JWT_ISSUER: "test", JWT_AUDIENCE: "test",
  RIDER_OFFLINE_SECONDS: 60, ENABLE_RATE_LIMIT: true,
  LLM_API_KEY: "dummy", LLM_BASE_URL: "https://mock.invalid/v1", LLM_MODEL: "mock"
} }));
vi.mock("../../src/infra/db/prisma", () => ({ prisma: {
  order: { findUnique: db.order }, routePlan: { findUnique: async () => null }
} }));
vi.mock("../../src/infra/redis/client", () => ({
  redis: { eval: db.limit, zscore: db.seen, hmget: async () => ["0","0"] },
  seenKey: "seen", metadataKey: "meta"
}));

const app = express().use(express.json()).use("/api", supportRouter).use(errorHandler);
const id = "11111111-1111-4111-8111-111111111111";
const ask = (actor = "owner", role: Role = Role.CUSTOMER, question = "Where is it?") => {
  const req = request(app).post("/api/support/ask");
  if (actor) req.set("Authorization", "Bearer " + signToken({ id: actor, role }));
  return req.send({ question, order_id: id });
};
const names = ["get_order_status","get_rider_location","get_order_eta","classify_delay_reason"];
const calls = names.map(name => ({ id: name, type: "function", function: { name, arguments: "{}" } }));
const response = (message: object) => Response.json({ choices: [{ message }] });
const answer = "Your order is picked up. Estimated delivery time: about 5 minutes. Current dispatch assessment: delivery in progress.";
function fixture(changes: object = {}) {
  db.order.mockResolvedValue({
    id, customerId: "owner", status: "PICKED_UP", paymentStatus: "PAID",
    createdAt: new Date(), updatedAt: new Date(), assignment: { assignedAt: new Date() },
    assignedRiderId: "rider", deliveryLat: 0.01, deliveryLng: 0, offers: [], ...changes
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", db.provider);
  env.ENABLE_EXTERNAL_LLM = true;
  env.LLM_MODEL = "mock";
  db.limit.mockResolvedValue([1,0]);
  db.seen.mockResolvedValue(String(Date.now()/1000));
  fixture();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("returns only verified text and binds four tool results to the authorized order", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  db.provider.mockResolvedValueOnce(response({ tool_calls: calls })).mockResolvedValueOnce(response({ content: answer }));
  const result = await ask().expect(200);
  expect(result.body).toMatchObject({ mode: "llm", answer, eta_seconds: 250, delay_reason: "DELIVERY_IN_PROGRESS" });
  expect(result.body.tools).toBeUndefined();
  expect(db.provider).toHaveBeenCalledTimes(2);
  expect(timeout.mock.calls.filter(([ms]) => ms === 12000)).toHaveLength(2);
  const [first, last] = db.provider.mock.calls.map(([,init]) => JSON.parse(init.body));
  expect(first.tool_choice).toBe("required");
  expect(first.tools.map((t: typeof calls[number]) => t.function.name)).toEqual(names);
  expect(last.tool_choice).toBe("none");
  const results = last.messages.slice(-4);
  expect(results.map((m: {tool_call_id:string}) => m.tool_call_id)).toEqual(names);
  const facts = results.map((m: {content:string}) => JSON.parse(m.content));
  expect(facts.map((f: {order_id:string}) => f.order_id)).toEqual(names.map(() => id));
  expect(facts[0]).toMatchObject({ status:"PICKED_UP",payment_status:"PAID" });
  expect(facts[1]).toMatchObject({ lat:0,lng:0,location_stale:false });
  expect(facts[2].eta_seconds).toBe(250);
  expect(facts[3].delay_reason).toBe("DELIVERY_IN_PROGRESS");
});

it.each(["timeout","quota","invented","foreign argument","unknown tool","no calls"])("falls back on %s", async failure => {
  if (failure === "timeout") db.provider.mockRejectedValueOnce(new DOMException("expired","TimeoutError"));
  if (failure === "quota") db.provider.mockResolvedValueOnce(new Response(null,{status:429}));
  if (failure === "invented") db.provider.mockResolvedValueOnce(response({ tool_calls:calls })).mockResolvedValueOnce(response({content:"Traffic accident"}));
  if (failure === "no calls") db.provider.mockResolvedValueOnce(response({content:"Traffic accident"}));
  if (failure === "foreign argument" || failure === "unknown tool") {
    db.provider.mockResolvedValueOnce(response({tool_calls:[{...calls[0],function: failure === "unknown tool"
      ? {name:"delete_order",arguments:"{}"} : {name:names[0],arguments:'{"order_id":"other"}'} }]}));
  }
  expect((await ask().expect(200)).body).toMatchObject({mode:"fallback",answer});
  expect(db.provider).toHaveBeenCalledTimes(failure === "invented" ? 2 : 1);
});

it("blocks anonymous, wrong-role and cross-customer access before inference", async () => {
  await ask("").expect(401);
  await ask("owner",Role.RIDER).expect(403);
  await ask("other").expect(403);
  expect(db.order).toHaveBeenCalledTimes(1);
  expect(db.provider).not.toHaveBeenCalled();
});
it("enforces the support bucket and fails closed on Redis errors", async () => {
  db.limit.mockResolvedValueOnce([0,3]).mockRejectedValueOnce(new Error("offline"));
  await ask().expect(429).expect("Retry-After","3");
  expect(db.limit.mock.calls[0]!.slice(2)).toEqual(["tomato:ratelimit:support:owner",expect.any(Number),20,20/60,1]);
  await ask().expect(503);
  expect(db.provider).not.toHaveBeenCalled();
});
it.each([
  ["PAYMENT_PENDING",{paymentStatus:"PENDING"},250],
  ["RESTAURANT_PREPARING",{status:"PLACED",assignedRiderId:null},null],
  ["WAITING_FOR_RIDER",{status:"READY",assignment:null,assignedRiderId:null},null],
  ["OFFER_TIMEOUT",{status:"READY",assignment:null,assignedRiderId:null,offers:[{state:"EXPIRED"}]},null],
  ["PICKUP_DELAY",{status:"READY",restaurant:{lat:0,lng:0},assignment:{assignedAt:new Date(Date.now()-610000)}},269],
  ["RIDER_OFFLINE",{},null],
  ["ETA_EXCEEDED",{createdAt:new Date(Date.now()-3700000)},250],
  ["NO_DELAY",{status:"DELIVERED"},0],
  ["NO_DELAY",{status:"CANCELLED"},null]
] as const)("classifies %s without a model", async (delay_reason,changes,eta_seconds) => {
  env.LLM_MODEL = "";
  fixture(changes);
  if (delay_reason === "RIDER_OFFLINE") db.seen.mockResolvedValue(null);
  expect((await ask().expect(200)).body).toMatchObject({mode:"fallback",delay_reason,eta_seconds});
  expect(db.provider).not.toHaveBeenCalled();
});

it("keeps inference off with credentials and supplies only requested details", async () => {
  env.ENABLE_EXTERNAL_LLM = false;
  const detail = await ask("owner", Role.CUSTOMER, "Was payment received and where is my rider?");
  expect(detail.body.answer).toContain("Payment status: paid.");
  expect(detail.body.answer).toContain("Rider last seen near 0.000, 0.000 at");
  expect((await ask()).body.answer).toBe(answer);
  db.seen.mockResolvedValue(null);
  const stale = await ask("owner", Role.CUSTOMER, "Where is the rider?");
  expect(stale.body.answer).toContain("Current rider location is unavailable.");
  expect(stale.body.answer).not.toContain("0.000");
  expect(db.provider).not.toHaveBeenCalled();
});
it("accepts a verified payment reply from the mock provider", async () => {
  const content = answer + " Payment status: paid.";
  db.provider.mockResolvedValueOnce(response({tool_calls:calls})).mockResolvedValueOnce(response({content}));
  expect((await ask("owner",Role.CUSTOMER,"Have I paid?")).body).toMatchObject({mode:"llm",answer:content});
});

it.each([
  ["Where is my order?", "Your order is picked up.", true],
  ["Why is it late?", "Current dispatch assessment: delivery in progress.", false],
  ["When will it arrive?", "Estimated delivery time: about 5 minutes.", false],
  ["Order status?", "Your order is picked up.", false]
] as const)("executes authorized offline tools for %s", async (question, opening, location) => {
  env.ENABLE_EXTERNAL_LLM = false;
  const status = vi.spyOn(supportTools, "get_order_status");
  const position = vi.spyOn(supportTools, "get_rider_location");
  const eta = vi.spyOn(supportTools, "get_order_eta");
  const reason = vi.spyOn(supportTools, "classify_delay_reason");
  await ask("other", Role.CUSTOMER, question).expect(403);
  for (const spy of [status, position, eta, reason]) expect(spy).not.toHaveBeenCalled();
  const { body } = await ask("owner", Role.CUSTOMER, question).expect(200);
  for (const spy of [status, eta, reason]) {
    expect(spy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ order_id: id }));
  }
  expect(position).toHaveBeenCalledTimes(location ? 1 : 0);
  expect(body.answer.startsWith(opening)).toBe(true);
  expect(body.answer.includes("0.000, 0.000")).toBe(location);
  expect(body).toMatchObject({ mode: "fallback", status: "PICKED_UP", eta_seconds: 250 });
  expect(body.tools).toBeUndefined();
  expect(db.provider).not.toHaveBeenCalled();
});

it("renders the returned ETA instead of reading around the tool", async () => {
  env.ENABLE_EXTERNAL_LLM = false;
  const original = supportTools.get_order_eta;
  vi.spyOn(supportTools, "get_order_eta").mockImplementation(f => ({ ...original(f), eta_seconds: 600 }));
  const { body } = await ask("owner", Role.CUSTOMER, "ETA?").expect(200);
  expect(body.eta_seconds).toBe(600);
  expect(body.answer).toContain("about 10 minutes");
});
