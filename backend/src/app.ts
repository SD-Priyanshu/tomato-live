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

const uuidPath = (name: string) => ({
  in: "path", name, required: true, schema: { type: "string", format: "uuid" }
} as const);

export const openapi = {
  openapi: "3.0.3",
  info: {
    title: "Tomato Live API",
    version: "1.0.0",
    description: "Order dispatch, payment confirmation, rider tracking and grounded customer support."
  },
  servers: [{ url: "/" }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Error: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message", "request_id", "details"],
            properties: {
              code: { type: "string" }, message: { type: "string" },
              request_id: { type: "string" }, details: { type: "array", items: {} }
            }
          }
        }
      }
    }
  },
  paths: {
    "/api/auth/login": {
      post: {
        summary: "Exchange demo credentials for a JWT",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email", "password"], properties: { email: { type: "string", format: "email" }, password: { type: "string" } } } } } },
        responses: { "200": { description: "Signed bearer token" }, "401": { description: "Invalid credentials" } }
      }
    },
    "/api/eval/actors": {
      post: {
        summary: "Create isolated evaluation actors and fixture menu",
        parameters: [{ name: "X-Include-Menu", in: "header", required: false, schema: { type: "boolean" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["riders", "restaurants", "customers", "near", "rider_capacity"] } } } },
        responses: { "201": { description: "Fresh id/token pairs, rider capacity and optional menu_items" }, "404": { description: "Evaluation hook disabled" } }
      }
    },
    "/api/orders": {
      get: {
        security: [{ bearerAuth: [] }],
        summary: "List orders visible to the authenticated actor",
        responses: { "200": { description: "Actor-scoped orders with restaurant, items and delivery location" } }
      },
      post: {
        security: [{ bearerAuth: [] }],
        summary: "Create an order (requires Idempotency-Key)",
        parameters: [{ in: "header", name: "Idempotency-Key", required: true, schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["restaurant_id", "items", "delivery_location"] } } } },
        responses: { "201": { description: "Created order" }, "409": { description: "Idempotency conflict" } }
      }
    },
    "/api/restaurants": {
      get: {
        security: [{ bearerAuth: [] }],
        summary: "List active restaurants and menu items for customers",
        responses: { "200": { description: "Restaurant locations and active menu items" } }
      }
    },
    "/api/orders/{id}": {
      get: { security: [{ bearerAuth: [] }], summary: "Get an authorized order", parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }], responses: { "200": { description: "Order" } } }
    },
    "/api/orders/{id}/status": {
      parameters: [uuidPath("id")],
      post: {
        security: [{ bearerAuth: [] }],
        summary: "Advance order using the role-aware state machine",
        responses: { "200": { description: "Updated order" }, "409": { description: "Illegal transition" } }
      }
    },
    "/api/riders/{id}/location": {
      parameters: [uuidPath("id")],
      post: {
        security: [{ bearerAuth: [] }],
        summary: "Ingest current rider position",
        responses: { "200": { description: "Location acknowledged" } }
      }
    },
    "/api/riders/me": {
      get: {
        security: [{ bearerAuth: [] }],
        summary: "Get the authenticated rider profile and current route plan",
        responses: { "200": { description: "Rider capacity, location freshness and route stops" } }
      }
    },
    "/api/riders/{id}/offers": {
      parameters: [uuidPath("id")],
      get: {
        security: [{ bearerAuth: [] }],
        summary: "List pending unexpired offers",
        responses: { "200": { description: "Pending offers" } }
      }
    },
    "/api/riders/{id}/offers/{offerId}/accept": {
      parameters: [uuidPath("id"), uuidPath("offerId")],
      post: {
        security: [{ bearerAuth: [] }],
        summary: "Accept a live offer before its deadline",
        responses: { "200": { description: "Assignment" }, "409": { description: "Offer expired or unavailable" } }
      }
    },
    "/api/orders/{id}/track": {
      parameters: [uuidPath("id")],
      get: {
        security: [{ bearerAuth: [] }],
        summary: "Authorized SSE order tracking stream",
        parameters: [{ in: "header", name: "Last-Event-ID", schema: { type: "integer" } }],
        responses: {
          "200": {
            description: "Server-Sent Events: snapshot, status, rider_location, eta, tracking_stale, delivered",
            content: { "text/event-stream": { schema: { type: "string" } } }
          }
        }
      }
    },
    "/api/payments/webhook": {
      post: {
        summary: "Verify and process payment provider webhooks",
        parameters: [{ in: "header", name: "X-Signature", required: true, schema: { type: "string", example: "t=1700000000,v1=<hex HMAC-SHA256>" } }],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["id", "type", "data"] } } } },
        responses: { "200": { description: "Event accepted idempotently" }, "401": { description: "Invalid signature" } }
      }
    },
    "/api/payments/mock": {
      post: {
        security: [{ bearerAuth: [] }],
        summary: "Run a customer-owned mock payment in non-production environments",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["order_id"], properties: { order_id: { type: "string", format: "uuid" } } } } } },
        responses: { "200": { description: "Mock payment processed" }, "404": { description: "Unavailable in production" } }
      }
    },
    "/api/support/ask": {
      post: {
        security: [{ bearerAuth: [] }],
        summary: "Ask a tool-grounded question about an owned order",
        responses: { "200": { description: "Verified status, ETA and delay reason" } }
      }
    },
    "/api/ops/metrics": { get: { security: [{ bearerAuth: [] }], summary: "Admin operational metrics", responses: { "200": { description: "Metrics" } } } },
    "/api/ops/delays": { get: { security: [{ bearerAuth: [] }], summary: "Admin delay-reason aggregates", responses: { "200": { description: "Delay counts" } } } },
    "/health/live": { get: { summary: "Process liveness", responses: { "200": { description: "Live" } } } },
    "/health/ready": { get: { summary: "Database, Redis and worker readiness", responses: { "200": { description: "Ready" }, "503": { description: "Dependency unavailable" } } } }
  }
} as const;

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
