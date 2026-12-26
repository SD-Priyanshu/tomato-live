import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import pinoHttp from "pino-http";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { errorHandler, notFound } from "./middleware/errors";
import { controlRouter } from "./modules/control";
import { authRouter, evalRouter } from "./modules/auth/router";
import { ordersRouter } from "./modules/orders/router";
import { paymentsRouter } from "./modules/payments/router";
import { restaurantsRouter } from "./modules/restaurants/router";
import { ridersRouter } from "./modules/riders/router";
import { supportRouter } from "./modules/support/router";
import { fixtureKey } from "./config/fixture";
import { assertReady, opsRouter } from "./modules/ops/router";
import { trackingRouter } from "./modules/tracking/router";

import { openapi } from "./openapi";
export { openapi };

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", env.HOSTED_MODE ? 1 : false);
app.use(cors({ origin: env.CORS_ORIGIN === "*" ? true : env.CORS_ORIGIN.split(",").map((origin) => origin.trim()) }));
app.use(pinoHttp({
  level: env.LOG_LEVEL,
  autoLogging: !env.HOSTED_MODE,
  genReqId: (req, res) => {
    const requestId = randomUUID();
    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    return requestId;
  },
  redact: ["req.headers.authorization", "req.headers.cookie", 'req.headers["x-demo-session"]', 'req.headers["x-fixture-key"]', 'res.headers["set-cookie"]', "req.body.password", 'req.headers["x-signature"]']
}));
app.use("/api/payments/webhook", express.raw({ type: "application/json", limit: "64kb" }));
app.use(express.json({ limit: "64kb" }));

app.get("/health/live", (_req, res) => res.status(200).json({ live: true }));
app.get("/health/ready", async (_req, res, next) => {
  try {
    await assertReady();
    res.status(200).json({ ready: true });
  } catch (error) {
    next(error);
  }
});
app.get("/openapi.json", (_req, res) => res.json(openapi));
app.get("/docs", (req, res, next) => {
  if (req.path !== "/docs") return next();
  res.type("html").send(swaggerUi.generateHTML(openapi).replace("<head>", '<head><base href="/docs/">'));
});
app.use("/docs", swaggerUi.serve, swaggerUi.setup(openapi));

app.use("/api/control",controlRouter);
app.use("/api", authRouter);
if (env.ENABLE_EVAL_HOOKS) app.use("/api", evalRouter);
else {
  // The hosted simulator creates fixtures via the existing API on loopback only.
  if (env.HOSTED_MODE === "portfolio") app.use("/api", (req, res, next) => {
    if (req.get("X-Fixture-Key") === fixtureKey && req.socket.remoteAddress === "127.0.0.1" && req.headers.host === "127.0.0.1:" + env.PORT)
      return evalRouter(req, res, next);
    next();
  });
  app.use("/api/eval", notFound);
}
app.use("/api/orders", ordersRouter);
app.use("/api", paymentsRouter);
app.use("/api/restaurants", restaurantsRouter);
app.use("/api/riders", ridersRouter);
app.use("/api", supportRouter);
app.use("/api", trackingRouter);
app.use("/api", opsRouter);

app.use(notFound);
app.use(errorHandler);

export { app };
