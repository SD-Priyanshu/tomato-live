import { OrderStatus, PaymentStatus, Role } from "@prisma/client";

type Schema = Record<string, unknown>;
const object = (properties: Schema, required = Object.keys(properties)) => ({ type: "object", properties, required });
const array = (items: Schema) => ({ type: "array", items });
const integer = (minimum: number, maximum?: number) => ({ type: "integer", minimum, maximum });
const string = { type: "string" };
const uuid = { ...string, format: "uuid", example: "11111111-1111-4111-8111-111111111111" };
const date = { ...string, format: "date-time" };
const bool = { type: "boolean" };
const text = (example: string, maxLength: number) => ({ ...string, minLength: 1, maxLength, example });
const point = (limit: number) => object({
  lat: { type: "number", minimum: -limit, maximum: limit, example: 28.6139 },
  lng: { type: "number", minimum: -180, maximum: 180, example: 77.209 }
});
const geo = point(85.05112878);
const status = { ...string, enum: Object.values(OrderStatus), example: "PLACED" };
const payment = { ...string, enum: Object.values(PaymentStatus) };
const order = { id: uuid, status, total: { ...integer(0), description: "Minor currency units", example: 500 } };
const identity = { id: uuid, token: { ...string, description: "Bearer JWT", example: "<actor JWT>" } };
const menu = array(object({ id: uuid, name: string, price_minor: integer(0) }));
const eta = { ...integer(0), nullable: true };
const delay = { ...string, enum: ["PAYMENT_PENDING", "RESTAURANT_PREPARING", "WAITING_FOR_RIDER",
  "OFFER_TIMEOUT", "RIDER_OFFLINE", "PICKUP_DELAY", "DELIVERY_IN_PROGRESS", "ETA_EXCEEDED", "NO_DELAY", "UNKNOWN"] };
const json = (schema: Schema) => ({ "application/json": { schema } });
const body = (schema: Schema, example?: Schema) => ({
  required: true, content: { "application/json": { schema, example } }
});
const bearer = [{ bearerAuth: [] }];
const header = (name: string, schema: Schema, required = true) => ({ in: "header", name, required, schema });
const uuidPath = (name: string) => ({ in: "path", name, required: true, schema: uuid });
const errorDescriptions: Record<number, string> = {
  400: "Invalid input or malformed JSON", 401: "Missing or invalid authentication or signature",
  403: "Role or ownership denied", 404: "Resource missing or feature disabled",
  409: "State, amount, timestamp or idempotency conflict", 413: "Body exceeds 64 KiB",
  429: "Rate or stream limit reached", 500: "Unexpected error", 503: "Dependency unavailable"
};
function errors(...codes: number[]) {
  return Object.fromEntries([...codes, 500].map(code => [code, {
    description: errorDescriptions[code],
    ...(code === 429 ? { headers: { "Retry-After": { description: "Seconds for token bucket throttling", schema: integer(1) } } } : {}),
    content: json({ $ref: "#/components/schemas/Error" })
  }]));
}
function responses(schema: Schema, codes: number[], code = 200) {
  return { [code]: { description: code === 201 ? "Created" : "Success", content: json(schema) }, ...errors(...codes) };
}
const read = [400, 401, 403, 404, 429, 503];
const write = [...read, 409, 413];
const snapshot = object({
  order_id: uuid, status, rider_id: { ...uuid, nullable: true }, version: integer(1),
  location: { ...geo, nullable: true }, eta_seconds: eta, eta_is_estimate: bool,
  updated_at: date, location_stale: bool
});
const trackingEvents = {
  Snapshot: snapshot,
  RiderLocation: object({ event: string, order_id: uuid, rider_id: uuid, ...geo.properties,
    eta_seconds: integer(0), status, location_stale: bool, updated_at: date }),
  Eta: object({ event: string, order_id: uuid, eta_seconds: integer(0), computed_at: date }),
  TrackingStale: object({ event: string, order_id: uuid, rider_id: uuid, location_stale: bool, updated_at: date }),
  OrderEvent: object({ order_id: uuid, version: integer(1), status, payment_status: payment,
    rider_id: uuid, event: string, offer_id: uuid, reason: string }, ["order_id"])
};

export const openapi = {
  openapi: "3.0.3",
  info: { title: "Tomato Live API", version: "1.0.0",
    description: "Order totals use minor currency units. Supply the actor JWT using Authorize. Hosted support runs offline." },
  servers: [{ url: "/" }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
    schemas: {
      Error: object({ error: object({ code: { ...string, example: "INVALID_INPUT" },
        message: { ...string, example: "Request validation failed" }, request_id: string, details: array({}) }) }),
      ...trackingEvents
    }
  },
  paths: {
    "/api/auth/login": { post: {
      summary: "Exchange credentials for a JWT",
      requestBody: body(object({ email: { ...string, format: "email", maxLength: 254 },
        password: { ...string, format: "password", minLength: 1, maxLength: 128 } })),
      responses: responses(object({ token: identity.token, actor: object({ id: uuid, role: { ...string, enum: Object.values(Role) } }) }),
        [400, 401, 413, 429, 503])
    } },
    "/api/eval/actors": { post: {
      summary: "Create fresh identities when evaluator hooks are enabled",
      parameters: [header("X-Include-Menu", bool, false)],
      requestBody: body(object({ riders: { ...integer(0, 100), example: 2 }, restaurants: integer(1, 20),
        customers: integer(1, 100), near: geo, rider_capacity: { ...integer(1, 10), example: 2 } })),
      responses: responses(object({
        riders: array(object({ ...identity, capacity: integer(1, 10) })),
        restaurants: array(object({ ...identity, menu_items: { ...menu, description: "Only with X-Include-Menu set to true" } }, ["id", "token"])),
        customers: array(object(identity))
      }), [400, 404, 413, 429, 503], 201)
    } },
    "/api/orders": {
      get: { security: bearer, summary: "List visible orders", responses: { "200": { description: "Actor-scoped order list" } } },
      post: {
        security: bearer, summary: "Customer creates an order. Identical key and payload replay the original 201.",
        parameters: [header("Idempotency-Key", text("checkout-1", 128))],
        requestBody: body(object({ restaurant_id: uuid, delivery_location: point(90),
          items: { ...array(object({ menu_item_id: uuid, quantity: { ...integer(1, 50), example: 1 } })),
            minItems: 1, maxItems: 30, description: "Distinct active menu item IDs from the restaurant" } })),
        responses: responses(object(order), write, 201)
      }
    },
    "/api/restaurants": { get: {
      security: bearer, summary: "Customers and admins can look up menus",
      responses: responses(object({ restaurants: array(object({ id: uuid, name: string, location: point(90), menu_items: menu })) }),
        [401, 403, 429, 503])
    } },
    "/api/orders/{id}": { parameters: [uuidPath("id")], get: {
      security: bearer, summary: "Read an order as owner, restaurant, assigned rider or admin",
      responses: responses(object({ ...order, payment_status: payment, version: integer(1) }), read)
    } },
    "/api/orders/{id}/status": { parameters: [uuidPath("id")], post: {
      security: bearer, summary: "Advance or cancel an order",
      description: "Restaurant accepts paid orders and marks READY. Assigned rider marks PICKED_UP then DELIVERED. Admin can perform either role. Customer may cancel PLACED. Restaurant/admin may cancel through READY with a nonblank reason. Same status is a no-op.",
      requestBody: body(object({ status: { ...status, example: "ACCEPTED" }, reason: text("Kitchen closed", 500) },
        ["status"]), { status: "ACCEPTED" }),
      responses: responses(object(order), [400, 401, 403, 404, 409, 413])
    } },
    "/api/riders/{id}/location": { parameters: [uuidPath("id")], post: {
      security: bearer, summary: "Rider reports own position every five seconds",
      requestBody: body(object({ ...geo.properties, timestamp: { ...integer(1), format: "int64",
        description: "Optional Unix milliseconds within 30 seconds of receipt. Older samples rejected." } }, ["lat", "lng"]),
        { lat: 28.6139, lng: 77.209 }),
      responses: responses(object({ received: bool, server_time: date }), write)
    } },
    "/api/riders/{id}/offers": { parameters: [uuidPath("id")], get: {
      security: bearer, summary: "Rider lists own pending unexpired offers",
      responses: responses(object({ offers: array(object({ offer_id: uuid, order_id: uuid })) }), read)
    } },
    "/api/riders/{id}/offers/{offerId}/accept": { parameters: [uuidPath("id"), uuidPath("offerId")], post: {
      security: bearer, summary: "Rider accepts own offer before expiry. No request body required.",
      description: "Requires a fresh location. Expired, closed, offline, incompatible or over-capacity offers return 409.",
      responses: responses(object({ order_id: uuid, rider_id: uuid, status: { ...string, enum: ["READY"] } }), write)
    } },
    "/api/orders/{id}/track": { parameters: [uuidPath("id")], get: {
      security: bearer, summary: "Stream one order as its customer or admin",
      parameters: [header("Last-Event-ID", { ...integer(0), example: 2 }, false)],
      responses: {
        "200": {
          description: "SSE. Positive Last-Event-ID replays up to 100 newer durable versions before snapshot. Status and delivered use OrderEvent. Live rider_location, eta and tracking_stale use RiderLocation, Eta and TrackingStale schemas. Location events are transient. Heartbeats are comments.",
          content: { "text/event-stream": { schema: { type: "string" },
            example: 'id: 1\nevent: snapshot\ndata: {"order_id":"11111111-1111-4111-8111-111111111111","status":"PLACED","version":1,"rider_id":null,"location":null,"eta_seconds":null,"eta_is_estimate":true,"updated_at":"2026-12-26T00:00:00Z","location_stale":false}\n\n' } }
        },
        ...errors(...read)
      }
    } },
    "/api/payments/webhook": { post: {
      summary: "Verify a signed provider event against the exact raw JSON bytes",
      parameters: [header("X-Signature", { ...string, example: "t=1700000000,v1=<64 hex digits>",
        description: "Use current Unix seconds t and hex HMAC-SHA256 of t + '.' + raw body with the webhook secret. Default tolerance 300 seconds." })],
      requestBody: body(object({ id: text("evt_001", 200), type: { ...string, enum: ["payment.succeeded"] },
        data: object({ order_id: uuid, amount: order.total }) })),
      responses: responses(object({ received: bool, result: { ...string,
        enum: ["processed", "already_processed", "already_paid", "refund_required"] } }), [400, 401, 404, 409, 413])
    } },
    "/api/support/ask": { post: {
      security: bearer, summary: "Ask about an owned order or use admin access",
      description: "Omit order_id for a clarification prompt. Hosted fallback uses deterministic read-only tools. Only admins requesting a trace receive tools.",
      parameters: [header("X-Control-Trace", { ...string, enum: ["1"] }, false)],
      requestBody: body(object({ order_id: uuid, question: text("Where is my order?", 1000) }, ["question"])),
      responses: responses(object({
        answer: { ...string, example: "Your order is placed. Estimated delivery time: currently unavailable. Current dispatch assessment: payment pending. Current rider location is unavailable." },
        order_id: { ...uuid, nullable: true }, status: { ...status, nullable: true, enum: [...status.enum, null] },
        eta_seconds: eta, delay_reason: delay, as_of: date, mode: { ...string, enum: ["fallback", "llm"] }, tools: array(string)
      }, ["answer", "order_id", "status", "eta_seconds", "delay_reason", "as_of", "mode"]), [...read, 413])
    } },
    "/api/ops/delays": { get: {
      security: bearer, summary: "Admin delay reasons for up to 500 open orders",
      responses: responses(object({ counts: { type: "object", additionalProperties: integer(0) },
        sample_size: integer(0, 500), generated_at: date }), [401, 403])
    } },
    "/api/riders/me": {
      get: {
        security: [{ bearerAuth: [] }],
        summary: "Get the authenticated rider profile and current route plan",
        responses: { "200": { description: "Rider capacity, location freshness and route stops" } }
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
    "/api/ops/metrics": { get: { security: [{ bearerAuth: [] }], summary: "Admin operational metrics", responses: { "200": { description: "Metrics" } } } },
    "/health/live": { get: { summary: "Process liveness", responses: { "200": { description: "Live" } } } },
    "/health/ready": { get: { summary: "Database, Redis and worker readiness", responses: { "200": { description: "Ready" }, "503": { description: "Dependency unavailable" } } } }
  }
} as const;
