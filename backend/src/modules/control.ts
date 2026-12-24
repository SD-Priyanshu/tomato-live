import { Router } from "express";
import { z } from "zod";
import { Role } from "@prisma/client";
import { env } from "../config/env";
import { AppError } from "../errors/app-error";
import { randomBytes, createHash } from "node:crypto";
import { signToken, authenticate, requireRoles } from "../middleware/auth";
import { rateLimit } from "../middleware/rate-limit";
import { prisma } from "../infra/db/prisma";
import { redis, geoKey, seenKey, metadataKey } from "../infra/redis/client";
import { runSimulation } from "../../scripts/simulation";
import { registerActors, newRun, log, measure, origin, settings, type Run } from "./monitor";
import { experiment, scenarios } from "./scenarios";

export const controlRouter = Router();
const enabled =
  process.env.ENABLE_CONTROL_CENTER === "true" && env.ENABLE_EVAL_HOOKS && env.NODE_ENV === "development";
const lock = "tomato:control:lock";
const history: Run[] = [];
let active: Run | undefined;
const summary = (r: Run) => ({
  id: r.id,
  state: r.state,
  scenario: r.scenario,
  started: r.started,
  ended: r.ended,
  config: r.config,
  metrics: r.sample?.metrics,
});
const detail = (r: Run) => ({
  ...summary(r),
  ...r.sample,
  feed: r.feed,
  decision: r.decision,
  streams: r.streams,
  evidence: r.evidence,
});

controlRouter.get("/overview", (_req, res) => {
  if (env.HOSTED_MODE) return res.status(404).end();
  res.set("Cache-Control", "no-store").json({
    enabled,
    scenarios,
    history: history.map(summary),
    active: active?.id ?? null,
    offlineSeconds: env.RIDER_OFFLINE_SECONDS,
    ttl: env.OFFER_TTL_SECONDS,
    batching: env.ENABLE_BATCHING,
    surge: env.ENABLE_SURGE,
  });
});
const actions = Router();
const demo = Router();
const hosted = env.HOSTED_MODE === "portfolio";
const demoEnabled = hosted || enabled && env.ENABLE_RATE_LIMIT && process.env.ENABLE_SIMULATION_DEMO === "true";
const owners = new WeakMap<Run, string>();
const cookieName = "tomato_demo";
const sessionKey = (id: string) => "tomato:demo:" + createHash("sha256").update(id).digest("hex");
demo.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!demoEnabled)
    return next(new AppError(403, "DEMO_DISABLED", env.HOSTED_MODE ? "Public runs are paused during competition evaluation." : "Open the local simulation stack on port 15173."));
  const source = req.get("origin");
  if (
    hosted ? (source !== env.CORS_ORIGIN || req.get("X-Tomato-Demo") !== "1") :
    !["localhost", "127.0.0.1"].includes(req.hostname) ||
    req.get("X-Tomato-Demo") !== "1" ||
    ((req.method !== "GET" || source) && source !== "http://" + req.hostname + ":15173") ||
    (req.get("sec-fetch-site") && req.get("sec-fetch-site") !== "same-origin")
  )
    return next(new AppError(403, "DEMO_ORIGIN", hosted ? "Use the configured dashboard origin." : "Use the local simulation page."));
  next();
});
demo.use(rateLimit(240, 60, "demo-total"), async (req, res, next) => {
  const id = hosted ? req.get("X-Demo-Session") : req
    .get("cookie")
    ?.split(/;\s*/)
    .find((c) => c.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  if (id && /^[a-f0-9]{64}$/.test(id) && (await redis.expire(sessionKey(id), 3600)))
    res.locals.owner = sessionKey(id);
  next();
});
demo.post("/session", rateLimit(30, 60, "demo-session"), async (_req, res) => {
  if (!res.locals.owner) {
    const id = randomBytes(32).toString("hex");
    await redis.set(sessionKey(id), "1", "EX", 3600);
    if (hosted) return res.json({ session: id });
    res.cookie(cookieName, id, { httpOnly: true, sameSite: "strict", path: "/api/control/demo" });
  }
  res.sendStatus(204);
});
demo.use((_req, res, next) =>
  res.locals.owner ? next() : next(new AppError(401, "SESSION_EXPIRED", "Reload to reconnect.")),
);
demo.get("/overview", (_req, res) => {
  const mine = history.filter((r) => owners.get(r) === res.locals.owner);
  res.json({
    scenarios,
    history: mine.map((r) => ({
      ...summary(r),
      evidence: r.feed.filter((e) => e.kind === "CHECK" || e.kind === "FAIL" || e.kind === "ERROR").slice(-3),
    })),
    busy: !!active,
    active: active && mine.includes(active) ? active.id : null,
  });
});
demo.use(actions);
controlRouter.use("/demo", demo);
controlRouter.use(authenticate, requireRoles(Role.ADMIN), (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!enabled)
    return next(new AppError(403, "CONTROL_DISABLED", "Enable only on the isolated development stack"));
  next();
});
controlRouter.use(actions);
function find(id: string, owner?: string) {
  const r = history.find((x) => x.id === id);
  if (!r || (owner && owners.get(r) !== owner)) throw new AppError(404, "RUN_NOT_FOUND", "Unknown run");
  return r;
}
actions.get("/runs/:id", rateLimit(150, 60, "control-read"), (req, res) => {
  res.json(detail(find(String(req.params.id), res.locals.owner)));
});
actions.post("/runs/:id/stop", (req, res) => {
  const r = find(String(req.params.id), res.locals.owner);
  if (active !== r) throw new AppError(409, "RUN_FINISHED", "Already finished");
  r.controller.abort();
  r.state = "STOPPING";
  res.status(202).json(summary(r));
});
actions.post("/runs/:id/ask", rateLimit(20, 60, "control-ask"), async (req, res) => {
  const r = find(String(req.params.id), res.locals.owner);
  const data = z
    .object({ order_id: z.string().uuid(), question: z.string().trim().min(1).max(500) })
    .strict()
    .parse(req.body);
  const order = r.sample?.orders.find((o) => o.id === data.order_id);
  if (!order) throw new AppError(404, "ORDER_NOT_FOUND", "Order outside this run");
  const response = await fetch(origin + "/api/support/ask", {
    method: "POST",
    headers: {
      "X-Control-Trace": "1",
      Authorization: res.locals.owner
        ? "Bearer " + signToken({ role: Role.CUSTOMER, id: order.customerId })
        : req.get("authorization")!,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(28000),
  });
  res.status(response.status).json(await response.json());
});

actions.post("/runs", rateLimit(hosted ? 4 : 30, 60, "control-start"), async (req, res) => {
  const input = z
    .union([
      z.object({ config: settings }).strict(),
      z.object({ scenario: z.string().refine((v) => scenarios.some((s) => s[0] === v)) }).strict(),
    ])
    .parse(req.body);
  const name = "scenario" in input ? input.scenario : "";
  const config =
    "config" in input
      ? input.config
      : {
          riders: ["nearest", "ignore", "retry", "late", "surge"].includes(name) ? 2 : 1,
          orders:
            name === "limit"
              ? 0
              : name === "third"
                ? 3
                : ["batch", "detour", "full", "eta", "surge"].includes(name)
                  ? 2
                  : 1,
          capacity: name === "full" ? 1 : 2,
          customers: name === "surge" ? 2 : 1,
          restaurants: name === "surge" ? 2 : 1,
          lat: 28.6139,
          lng: 77.209,
          rate: 1,
          duration: 90,
          ignore: 0,
          offline: 0,
        };
  // The shared settings schema already requires positive integer counts and duration.
  // Only the session-owned demo has these smaller limits, including the local demo.
  if (res.locals.owner && "config" in input) {
    if (config.lat !== 28.6139 || config.lng !== 77.209 || config.offline || config.ignore)
      throw new AppError(400, "DEMO_LIMIT", "Use the demo area with all riders online and responding.");
    if (config.riders > 10 || config.orders > 20 || config.restaurants > 4 ||
        config.customers > 10 || config.capacity > 2 || config.duration > 90 || config.rate > 2)
      throw new AppError(400, "DEMO_LIMIT",
        "Use whole numbers for riders (1-10), orders (1-20), restaurants (1-4), customers (1-10), capacity (1-2) and seconds (1-90). Maximum 2 orders per second.");
  }
  const r: Run = { ...newRun(config, name), sample: null };
  if (active || !(await redis.set(lock, r.id, "EX", 1800, "NX")))
    throw new AppError(409, "RUN_BUSY", "A simulation is already running");
  if (hosted) {
    const key = "tomato:demo:starts:" + Math.floor(Date.now() / 86400000);
    const starts = await redis.incr(key);
    if (starts === 1) await redis.expire(key, 172800);
    if (starts > 40) {
      await redis.del(lock);
      throw new AppError(429, "DEMO_LIMIT", "Daily demo allowance reached. Try again tomorrow.");
    }
  }
  if (res.locals.owner) owners.set(r, res.locals.owner);
  active = r;
  history.unshift(r);
  // Keep room for a simulation and a full pass through the scenario cards.
  history.splice(demoEnabled ? scenarios.length + 3 : 20);
  res.status(202).json(summary(r));
  void execute(r).catch(() => {
    r.state = "FAIL";
    log(r, "ERROR", "Control service dependency failure");
  });
});

// Only the actors generated by this run are retired. Never flush Redis or delete orders.
async function retire(r: Run) {
  if (!r.actors) return;
  const actors = r.actors;
  const ids = actors.riders.map((a) => a.id);
  await prisma.rider.updateMany({ where: { id: { in: ids } }, data: { availability: false } });
  await redis
    .multi()
    .zrem(geoKey, ...ids)
    .zrem(seenKey, ...ids)
    .exec();
  if (hosted && ids.length) {
    await redis.hdel(metadataKey, ...ids.flatMap(id => [id + ":lat", id + ":lng", id + ":client_ts"]));
  }
  const open = await prisma.order.findMany({
    where: {
      customerId: { in: actors.customers.map((c) => c.id) },
      status: { notIn: ["CANCELLED", "DELIVERED"] },
    },
  });
  for (let i = 0; i < open.length; i += 8)
    await Promise.all(
      open.slice(i, i + 8).map(async (o) => {
        const picked = o.status === "PICKED_UP";
        const actor = picked
          ? actors.riders.find((x) => x.id === o.assignedRiderId)
          : actors.restaurants.find((x) => x.id === o.restaurantId);
        if (!actor) throw new Error("Unexpected external assignment");
        const request = await fetch(origin + "/api/orders/" + o.id + "/status", {
          method: "POST",
          headers: { Authorization: "Bearer " + actor.token, "Content-Type": "application/json" },
          body: JSON.stringify({
            status: picked ? "DELIVERED" : "CANCELLED",
            reason: "End of isolated simulation",
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!request.ok) throw new Error("Retirement failed " + request.status);
        await request.text();
      }),
    );
  log(
    r,
    "CLEANUP",
    "Retired " +
      ids.length +
      " generated riders and closed " +
      open.length +
      " remaining orders. Report captured before cleanup.",
  );
}

async function execute(r: Run) {
  let refresh: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (!refresh && r.actors)
      refresh = measure(r)
        .then((sample) => {
          r.sample = sample;
        })
        .catch(() => {
          log(r, "ERROR", "Snapshot unavailable");
        })
        .finally(() => {
          refresh = undefined;
        });
  }, 1000);
  const deadline = setTimeout(() => r.controller.abort(), (r.config.duration + 180) * 1000);
  const c = r.config;
  log(r, "START", r.scenario || "Workload injection");
  let outcome = "FAIL";
  try {
    if (r.scenario) await experiment(r);
    else
      await runSimulation({
        ...c,
        baseUrl: origin,
        center: { lat: c.lat, lng: c.lng },
        duration: c.orders / c.rate,
        allMoving: !c.offline && !c.ignore,
        seed: 20261221,
        speed: 1,
        signal: r.controller.signal,
        onActors: async (actors) => {
          await registerActors(r, actors);
          log(r, "ACTORS", actors.riders.length + " riders created");
        },
        onAssignment: async (riderId) => {
          const plan = await prisma.routePlan.findUnique({ where: { riderId } });
          if (Array.isArray(plan?.stops))
            for (const stop of plan.stops) {
              if (stop && typeof stop === "object" && "order_id" in stop && typeof stop.order_id === "string")
                r.routes.set(stop.order_id, plan.stops);
            }
        },
        onInjection: () => {
          r.injected = Date.now();
          log(r, "DRAIN", "Injection ended");
        },
        onRequest: (path, status, ms) => {
          r.latencies.push(ms);
          if (!/\/(location|offers)$/.test(path) || status >= 400)
            log(r, "HTTP " + status, path + " / " + ms + " ms");
        },
        onError: (message) => {
          r.errors++;
          log(r, "ERROR", message);
        },
        onStream: (id, event, data) => {
          r.streams++;
          if (typeof data.eta_seconds === "number") r.eta.set(id, data.eta_seconds);
          log(r, "SSE", event + " / " + id + " / " + (data.eta_seconds ?? "-") + "s");
        },
      });
    outcome = r.scenario ? "PASS" : "COMPLETE";
  } catch (error) {
    if (!r.controller.signal.aborted) {
      r.errors++;
      log(r, "ERROR", error instanceof Error ? error.message : "Workflow failed");
    }
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
    await refresh;
    r.ended = Date.now();
    if (!r.injected) r.injected = r.ended;
    try {
      r.sample = await measure(r);
      const m = r.sample?.metrics;
      if (!m || m.duplicates || m.mismatches || m.violations || m.failedJobs || m.errors) outcome = "FAIL";
      else if (!r.scenario && (m.created !== c.orders || m.ready !== c.orders || m.delivered !== c.orders))
        outcome = "INCOMPLETE";
      r.evidence =
        r.feed.filter((e) => e.kind === "CHECK" || e.kind === "ERROR" || e.kind === "FAIL").at(-1)?.message ??
        "";
    } catch {
      outcome = "FAIL";
      log(r, "ERROR", "Could not verify database invariants");
    }
    if (r.controller.signal.aborted) outcome = "STOPPED";
    try {
      await retire(r);
    } catch {
      outcome = "FAIL";
      log(r, "ERROR", "Check isolated cohort cleanup");
    }
    await redis.del("tomato:control:actors").catch(() => undefined);
    r.actors = null;
    r.state = outcome;
    log(r, outcome, "Final report saved");
    active = undefined;
    await redis.eval(
      "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0",
      1,
      lock,
      r.id,
    );
  }
}
