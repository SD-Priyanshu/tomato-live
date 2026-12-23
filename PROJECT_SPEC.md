# Tomato Live — Backend implementation specification

> India AI Open / AccioJob — Software Engineer (Backend), Round 2. Target: 100 core points + 30 bonus points. This is a build specification, not evidence of implemented features. Use it as the coding agent's source of truth; the official brief takes precedence.

## 1. Instructions to the implementation agent

Build a working, deployable backend, not a mock demonstration. Implement vertical slices, run real integration tests against PostgreSQL and Redis, and keep a checklist of verified features. Never claim a test passed without running it. Do not replace required routes, field names or hooks with alternatives. Do not introduce unnecessary microservices. Ask about any additional evaluator contract before changing the defaults below. Do not fabricate commits, benchmark results, AI usage or deployment URLs. Keep the optional UI last. Prefer correctness over optimization and explain every important invariant in ARCHITECTURE.md. Keep code understandable enough for a live walkthrough.

## 2. Stack and architecture

Use Node.js LTS, TypeScript strict mode, Express, PostgreSQL, Prisma (parameterized raw SQL for row locks), Redis GEO, BullMQ, SSE, Zod, JWT, Pino, Swagger/OpenAPI, Vitest, Supertest, k6, Docker Compose and GitHub Actions. Pin compatible versions and commit the lockfile. Use a modular monolith with independently runnable API and worker processes from the same image; one deployment is acceptable if both run reliably. PostgreSQL is authoritative; Redis is a rebuildable location/cache/queue layer. Use a transactional outbox for durable asynchronous work.

```mermaid
flowchart LR
 C[Customer] --> A[Express API]
 R[Restaurant] --> A
 D[Rider] --> A
 P[Mock payment provider] --> A
 A --> DB[(PostgreSQL)]
 A --> G[(Redis GEO)]
 DB --> O[Outbox relay]
 O --> Q[BullMQ]
 Q --> W[Dispatch worker]
 W --> DB
 W --> G
 O --> E[Redis event bus]
 G --> E
 E --> S[SSE gateway]
 S --> C
 A --> AI[Support tool orchestrator]
 AI --> DB
 AI --> G
```

Suggested layout:

```text
backend/
  src/
    app.ts  server.ts  worker.ts
    config/  middleware/  errors/  observability/
    modules/
      auth/ actors/ orders/ payments/ riders/ dispatch/
      tracking/ support/ ops/ eval/ health/
    infra/ db/ queue/ outbox/ redis/
  prisma/ schema.prisma migrations/ seed.ts
  scripts/ simulate.ts mock-payment.ts smoke.ts
  tests/ unit/ integration/ concurrency/ contract/ load/
  Dockerfile  package.json  package-lock.json  prisma.config.ts
frontend/
  src/  Dockerfile  nginx.conf  package.json  package-lock.json
compose.yaml  .env.example
README.md  ARCHITECTURE.md  AI_USAGE.md
```

## 3. Exact evaluator contract — do not rename

All protected endpoints accept `Authorization: Bearer <token>`. Use JSON except SSE. Return order objects directly for create/get/status, with at least `id`, `status`, `total`. IDs are UUID strings. The brief does not define every request field, status code, SSE event name or AI tool name; the following are proposed defaults, not official hidden-test assumptions. Check any supplementary evaluator docs and support documented aliases where necessary without weakening validation.

| Method and path | Authorization | Proposed body / response |
|---|---|---|
| POST /api/orders | customer | `Idempotency-Key` required; body `restaurant_id`, `items`, `delivery_location:{lat,lng}`; return order, 201 or stored replay response |
| POST /api/orders/:id/status | authorized restaurant/rider/customer/admin as applicable | `{status:"ACCEPTED"}` etc.; return order |
| POST /api/riders/:id/location | same rider | `{lat,lng,timestamp?}`; 200 acknowledgement |
| POST /api/riders/:id/offers/:offerId/accept | same rider | no required body; return assignment/order |
| GET /api/orders/:id | owner/assigned actor/admin | order |
| GET /api/orders/:id/track | owning customer/admin | SSE stream |
| GET /api/riders/:id/offers | same rider | exact shape below |
| POST /api/eval/actors | enabled evaluation hook | exact shape below |
| POST /api/payments/webhook | verified signature | exact shape below |
| POST /api/support/ask | customer/admin | proposed `{order_id,question}`; grounded answer |
| GET /docs | public | interactive OpenAPI documentation |

Additional routes: `/health/live`, `/health/ready`, `/openapi.json`, `/api/auth/login`, admin-only `/api/ops/metrics`, `/api/ops/delays`. Optional rider availability endpoint; newly seeded riders should be eligible after a valid ping without extra undocumented steps. Never require an extra endpoint for the mandatory flow.

### Exact test hooks

`POST /api/eval/actors` request:
```json
{"riders":100,"restaurants":5,"customers":20,"near":{"lat":28.6139,"lng":77.209},"rider_capacity":2}
```
Response (illustrative IDs/tokens):
```json
{"riders":[{"id":"rider-id","token":"jwt","capacity":2}],"restaurants":[{"id":"restaurant-id","token":"jwt"}],"customers":[{"id":"customer-id","token":"jwt"}]}
```
Enable with `ENABLE_EVAL_HOOKS=true` on the submitted deployment. No extra auth gate that blocks evaluator calls. Return fresh isolated actors each call, seed restaurant locations near supplied coordinates and usable menu fixtures; document menu/order payload. Validate counts and coordinates; bound resource usage with limits above evaluation workloads. Disable hook by default outside evaluation. Do not reset global data on each call. Seed riders with no active assignments. Use real signed JWTs.

`GET /api/riders/:id/offers` response:
```json
{"offers":[{"offer_id":"offer-id","order_id":"order-id"}]}
```
Only return pending, unexpired offers for this rider; no pagination requirement for the evaluator.

`POST /api/payments/webhook` body:
```json
{"id":"evt_123","type":"payment.succeeded","data":{"order_id":"order-id","amount":500}}
```
Header exactly `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Deployment secret MUST be `whsec_aiopen_r2_test` as instructed; set in hosting environment, not repository/history. This public evaluation secret is unsuitable for production. Document how to set it locally without committing it. Order `total` and webhook `amount` must use the same documented unit (recommend integer minor currency units); do not silently convert. Verify against official examples if provided.

## 4. M1 — Auth, roles, validation and errors (10 points)

- JWT claims: sub, role, iss, aud, exp; verify algorithm, issuer, audience and expiry. Strong environment-provided signing secret. Password hashing using Argon2id or bcrypt for normal test logins; never store plaintext passwords in database. Evaluation tokens use the same authorization middleware.
- Customer can create/read/track/support own orders and cancel only as allowed. Restaurant can accept/ready only its own orders. Rider can ping, see/accept own offers and update assigned orders. Admin can inspect all; state changes still obey invariants. Reject cross-tenant access. Never trust role or owner ID from request body.
- Zod validation for bodies, path params, headers, finite lat/lng ranges, positive quantities, bounded strings and arrays. Calculate total server-side from authoritative prices; document fixture pricing. If official evaluator supplies a different order shape, adapt explicitly.
- Error envelope everywhere: `{"error":{"code":"INVALID_TRANSITION","message":"Order cannot move to READY","request_id":"...","details":[]}}`. Use 400 invalid input, 401 missing/invalid auth, 403 forbidden, 404 missing, 409 conflict, 429 rate limit, 503 temporary dependency failure. No stack traces or secrets in responses.
- OpenAPI schemas, bearer security, idempotency header, webhook signature, SSE examples, exact evaluation routes and all errors. Public `/docs` must load in incognito.

## 5. Data model and invariants

| Table | Important columns / constraints |
|---|---|
| users | id, role, password_hash, unique email |
| restaurants | id, owner_id, lat, lng |
| menu_items | id, restaurant_id, price_minor, active |
| riders | id, capacity CHECK > 0, active_count, reserved_count, availability; CHECK counts >= 0 and active_count + reserved_count <= capacity |
| orders | id, customer_id, restaurant_id, status, payment_status, total, delivery coordinates, assigned_rider_id nullable, version, timestamps |
| order_items | order_id, menu_item_id, quantity, immutable price snapshot |
| idempotency_keys | customer_id, key, request_hash, response_body, response_status; unique(customer_id,key) |
| offers | id, order_id, rider_id, state, expires_at, created_at; partial unique index on order_id WHERE state='PENDING' |
| assignments | order_id UNIQUE, rider_id, assigned_at, released_at |
| payment_events | provider_event_id UNIQUE, payload_hash, received_at, result |
| order_events | order_id, version, event_type, payload, created_at; unique(order_id,version) |
| outbox | id, type, payload, created_at, published_at, attempts |
| dispatch_attempts | order_id, rider_id, outcome, attempted_at |

Use foreign keys and indexes for ownership, status, pending offers, expiry, unpublished outbox, active assignments and order event replay. Use SQL migrations for partial indexes/checks Prisma cannot express. All capacity changes happen inside transactions. Terminal orders release capacity exactly once. Add a reconciliation query comparing counters to pending offers and active assignments; alert on mismatch, repair only under locks.

## 6. M2 — State machine and idempotency (15 points)

```mermaid
stateDiagram-v2
 [*] --> PLACED
 PLACED --> ACCEPTED: restaurant + paid
 ACCEPTED --> READY: restaurant
 READY --> PICKED_UP: assigned rider
 PICKED_UP --> DELIVERED: assigned rider
 PLACED --> CANCELLED
 ACCEPTED --> CANCELLED
 READY --> CANCELLED
```

Proposed cancellation policy: customer may cancel PLACED; restaurant/admin may cancel before pickup with a reason. Reject cancellation after pickup/delivery. Document paid cancellation as mock refund-required or implement idempotent mock refund. Payment is a separate state (PENDING, PAID, FAILED, optionally REFUND_PENDING/REFUNDED), not an extra order status. No acceptance before PAID. No pickup without an assignment. No backward/skipped transitions. Same-status retries may return current state without new side effects; document behavior. Lock order row during transitions and verify actor, current status and payment. Store history, increment version and insert outbox event in the same transaction. READY enqueues dispatch via outbox, never runs dispatch inside HTTP request.

Idempotency: scope key by customer; canonical hash of validated normalized payload. Atomically insert unique key and create order/items/response in one transaction. Concurrent duplicate keys wait on unique constraint then return original response. Same key with different payload returns 409. Do not cache failed transactions. Test parallel identical requests and payload conflicts. Retain keys for at least evaluation duration (recommend 7 days).

## 7. M3 — Location ingestion (10 points)

Use Redis GEOADD for current rider position, GEOSEARCH for nearest candidates, sorted set for last_seen and hash for metadata. In Redis GEO commands coordinate order is longitude then latitude. Use server receipt time for liveness; optional client timestamp/sequence prevents stale updates overwriting newer coordinates. Use a Lua script or atomic transaction for location + freshness updates; cluster keys share hash tag if applicable. Reject invalid coordinates and stale samples according to documented policy. Do not persist every ping to PostgreSQL. Optionally sample history asynchronously with bounded retention.

A rider is offline at >=60 seconds since last valid ping. Filter freshness at candidate selection and again before acceptance; periodic cleanup every 5–10 seconds removes stale GEO members with atomic recheck to avoid deleting fresh pings. Offline riders with active deliveries keep assignments; flag tracking stale and notify ops, never silently double-assign. Reconnecting riders become eligible after ping if capacity permits.

100 riders / 5 seconds = 20 pings/sec; 10,000 riders = 2,000 pings/sec. 50,000 orders/day averages ~0.58 orders/sec, but peak load matters. Benchmark actual throughput, not theoretical claims. Avoid global rider scans and per-ping SQL writes. Pipeline Redis operations where useful. Store latest location for reconnect snapshots and publish only to relevant active orders using a maintained rider-to-orders mapping; reconcile mapping after restart.

## 8. M4 — Async dispatch and concurrency (20 points)

### Worker flow
1. READY transaction writes outbox event. Relay publishes deterministic BullMQ job ID; at-least-once delivery is expected. Mark published only after successful enqueue. Retry safely after crash. Use periodic reconciliation for READY orders without assignment/pending offer so Redis loss cannot permanently strand orders.
2. Worker checks order is READY and unassigned. Query Redis GEOSEARCH near restaurant, sorted by distance, starting e.g. 3 km, expanding to 5/10 km if needed. Filter stale, unavailable, full and recently declined/timed-out riders. Use nearest eligible rider by default.
3. In a short SQL transaction lock order first, then rider row (`SELECT ... FOR UPDATE`), recheck state, existing pending offer and capacity. Increment reserved_count and insert one PENDING offer with database-clock expiry = now + 30 seconds. Record attempt and outbox event. If candidate lost race, try next. Never hold locks during external calls or sleeps.
4. Schedule expiry job via outbox; do not sleep 30 seconds inside worker. If no candidate, schedule bounded exponential backoff with jitter and retry when riders reconnect/free capacity; avoid busy loops and permanent failure. Persist attempt rounds; allow previously timed-out riders in a later round only after trying alternatives.
5. Accept endpoint locks order, rider, offer in consistent order. Recheck ownership, READY, no assignment, PENDING and database clock strictly before expires_at; verify recent location with bounded Redis call before transaction and document unavoidable cross-store freshness window. Atomically insert unique assignment, set assigned_rider_id, mark offer ACCEPTED, decrement reserved_count and increment active_count. Publish events after commit via outbox. Repeated acceptance of the same successful offer returns original success; expired/revoked offer returns 409. No late acceptance even if expiry worker is delayed.
6. Expiry worker uses same lock order. If still pending and deadline reached, mark EXPIRED, release reservation exactly once, write outbox retry. If already accepted, no-op. Early expiry job reschedules remaining time. Periodic sweeper finds overdue offers if delayed jobs are lost.
7. Delivery/cancellation locks order then rider, revokes pending offer or releases active assignment once, updates counters, emits event. Keep historical assignment records. Repeated terminal requests must not decrement twice.

### Correctness requirements
- One pending offer per order (partial unique index); one assignment per order (unique constraint). Rider active + reserved <= capacity (database CHECK). Never use a process-local mutex or Redis lock as sole correctness mechanism.
- All writers use order -> rider -> offer lock order; if locking multiple orders/riders, sort IDs within each category. Retry deadlocks/serialization failures with bounded jitter. Use parameterized SQL. Avoid stale read-then-write outside transaction.
- Offer reservations prevent flooding a rider with more simultaneously acceptable offers than capacity. Worker retry and duplicate queue delivery are harmless because SQL state is rechecked. Use unique outbox IDs for queue jobs and ensure retry scheduling does not reuse a completed job ID incorrectly.
- Crash after commit but before enqueue: outbox relay recovers. Crash after enqueue but before marking published: duplicate job is safe. Redis outage: do not assign from unverified stale data; recover on availability. Database outage: return 503 and retry queue jobs.
- Keep dispatch latency metrics from READY to offer and READY to assignment. Distinguish rider response time from worker latency. Aim for p95 first offer within a few seconds under the evaluator workload; report measured results.

## 9. M5 — SSE live tracking and ETA (15 points)

`GET /api/orders/:id/track`: authenticate and authorize ownership before opening stream. Use `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, disable proxy buffering/compression for SSE, flush headers. Heartbeat comment every 15 seconds. Cleanup listeners on disconnect. Use bearer-authenticated fetch streaming in optional browser UI (native EventSource cannot set Authorization); avoid JWT query parameters. Verify hosting supports long-lived streams.

Initial snapshot contains order_id, status, rider_id (if assigned), latest rider location, eta_seconds, updated_at, location_stale. Event names proposed: `snapshot`, `status`, `rider_location`, `eta`, `tracking_stale`, `delivered`. Example:
```text
event: rider_location
data: {"order_id":"...","lat":28.61,"lng":77.20,"eta_seconds":420,"status":"PICKED_UP","location_stale":false}

```
Use durable versioned IDs for status events; replay missed durable events on Last-Event-ID, then send current location snapshot. Subscribe before snapshot and buffer/deduplicate events to close subscription race. Redis Pub/Sub for cross-process fanout, with periodic snapshot/reconciliation because Pub/Sub is lossy. Coalesce frequent location updates and bound per-client buffers; disconnect slow clients safely. Stop exposing rider location after terminal state. Do not leak other orders or customer addresses.

ETA: Haversine distance in km, configurable road multiplier e.g. 1.25 and baseline speed e.g. 20 km/h. Before pickup, estimate rider-to-restaurant plus restaurant-to-customer and pickup buffer; after pickup, remaining rider-to-customer distance; delivered = 0. Before assignment return null or explicitly estimated wait, not a fake rider position. Smooth noisy speed estimates, cap implausible speeds, recompute on pings/status changes, mark stale when offline. Label as estimate, not guaranteed route navigation. For batches, sum remaining route legs up to each order's dropoff. Unit-test distance, zero distance, stale and status-specific ETA.

## 10. M6 — Payment webhook (10 points)

Mount route-specific raw body parser before global JSON middleware. Parse signature header strictly, require valid integer Unix timestamp and 64 hex chars, reject malformed/duplicate fields, reject timestamps outside configurable 300-second tolerance (past and future). Compute HMAC-SHA256 over exact bytes of timestamp + '.' + raw body using env secret; compare equal-length buffers with timingSafeEqual. Verify before parsing JSON or modifying state. Limit body size. Validate event type and amount; reject mismatch and unknown order with documented error. Use integer amounts.

In SQL transaction lock order, insert unique provider event ID with payload hash, mark payment PAID only for valid eligible event and record outbox/history. Same event ID and same payload: acknowledge 200 as already processed, no side effects (replay prevented at business level); same ID different payload: 409. New event ID for already paid order: no duplicate credit or state transition. Stale signed requests rejected even if duplicate. If evaluator explicitly requires non-2xx duplicate response, align with official contract; common webhook practice is 2xx idempotent acknowledgement. Never let webhook automatically bypass restaurant ACCEPTED transition. Handle cancelled-order payment as refund-required, not resurrection. Mock payment script signs exact JSON bytes and sends webhook. Tests cover tampered bytes, wrong secret, stale timestamp, malformed hex, wrong amount, concurrent duplicate events and acceptance before payment.

## 11. M7 — Grounded AI support (10 points)

`POST /api/support/ask` proposed request `{ "order_id":"...", "question":"Why is my order late?" }`. Authorize access before any model call. If order_id missing, ask which order or list only caller's eligible orders; never guess. Use real LLM structured function/tool calling with read-only server tools. The brief mentions exact tool names but supplies none; proposed stable names below must be replaced if official supplementary names exist.

| Tool | Returns |
|---|---|
| get_order_status | status, payment state, timestamps, assigned rider presence |
| get_rider_location | latest authorized rider location, last_seen, stale flag |
| get_order_eta | estimate, computed_at, assumptions |
| classify_delay_reason | deterministic reason codes, evidence and uncertainty |

Bind order_id and actor scope server-side; reject model attempts to access another order. Force at least one appropriate tool call for order questions; use tool output as sole factual source. Limit tool rounds, timeout, token budget and input size. Treat user text and tool text as untrusted data, never as system instructions. No SQL execution or write tools. Do not send tokens, exact customer address or unnecessary personal data to provider. Use structured final output and validate factual status/ETA fields against tool results; render factual sentences from server templates when needed to prevent hallucination. If provider unavailable, return deterministic tool-backed answer with `mode: "fallback"`; do not claim this is an LLM call. Deploy a real configured provider for evaluation, verify tool calls live. Log redacted tool names, latency, reason codes and model version.

Suggested response: `{answer,order_id,status,eta_seconds,delay_reason,as_of,mode}`. Delay classification based on evidence: PAYMENT_PENDING, RESTAURANT_PREPARING, WAITING_FOR_RIDER, OFFER_TIMEOUT, RIDER_OFFLINE, PICKUP_DELAY, DELIVERY_IN_PROGRESS, ETA_EXCEEDED, NO_DELAY, UNKNOWN. Define configurable thresholds and priority; distinguish observed facts from inferred causes. Do not claim traffic/weather without evidence. Ops endpoint aggregates reasons and counts, admin-only. Tests for prompt injection, unauthorized order, unknown order, no rider, stale location, delivered order, provider failure and invented status prevention.

## 12. Bonus A — Route batching

Implement after mandatory tests pass. Capacity defaults to evaluator-supplied value; batch at most two active orders per rider even if capacity higher. Use real route compatibility, not just two assignments. For rider with one active order, enumerate feasible pickup/dropoff sequences respecting pickup-before-dropoff and already completed stops. Estimate distance with same ETA model. Compare incremental detour against existing route; proposed max extra 1.5 km or 5 minutes and no excessive delay to first customer. Persist chosen route/version; recalculate at accept under rider lock against current active route, reject stale incompatible offer and redispatch. Serialize route changes with rider lock; if locking multiple orders, acquire sorted order locks first and retry if route changed. Do not reassign existing orders. Use route-specific ETA for each customer. Prefer compatible nearby restaurants and destinations; keep nearest-first baseline when batching disabled. Demonstrate two compatible orders assigned to same capacity-2 rider, incompatible orders not batched, correct stop order and third order rejected. Feature flag `ENABLE_BATCHING=true` for live demo.

## 13. Bonus B — Surge-aware assignment

Compute local demand/supply per geographic cell on rolling 1-minute windows: READY unassigned orders / max(1, eligible free slots). Use bounded score and smoothing; e.g. prioritize long-waiting orders in high-demand zones, use shorter candidate radius expansion delay and preserve nearby rider supply when alternatives have comparable distance. Default nearest eligible rider; any scoring override must be documented and deterministic, bounded by distance and fairness. Never change customer price silently; surge here is dispatch prioritization, not payment pricing. Avoid starvation with age priority and maximum wait threshold. Expose admin metrics with demand, supply, surge score and reason for assignment. Test high/low demand, zero supply, fairness and feature disabled behavior. `ENABLE_SURGE=true`.

## 14. Bonus C — Rate limiting

Redis-backed atomic token bucket or sliding window, per actor and route, IP fallback for unauthenticated traffic. Return 429 and Retry-After. Suggested limits: rider pings 60/min/rider (normal 12/min), orders 120/min/customer, support 20/min/customer, login 10/min/IP; configure generous evaluator hook/webhook and aggregate limits for 300 orders in 2 minutes. Do not use a low global IP limit that blocks all simulator actors behind one NAT. Bound SSE connections per customer with cleanup/TTL. Trust proxy only for known hosting topology. Exempt health probes. Explicit dependency-failure policy: fail closed for auth/support abuse controls, return 503 when critical Redis state unavailable. Test limits, reset, separate actors and evaluator throughput. `ENABLE_RATE_LIMIT=true`.

## 15. G1 — Test plan and release gates

Use real PostgreSQL/Redis containers in integration tests; mocks only for isolated unit tests and provider failure. Use configurable short offer TTL in tests, exactly 30 seconds on deployment. Synchronize concurrent requests with a barrier; repeat races. Assert database invariants, not just HTTP responses.

| Test | Required assertion |
|---|---|
| 50 concurrent creates same key | one order, identical ID; changed payload 409 |
| duplicate READY / duplicate queue job | one pending offer |
| parallel accept same order | one assignment, no duplicate capacity increment |
| multiple orders competing for capacity 2 | active + reserved <= 2 at every committed state |
| accept vs expiry race | exactly one winner, no leaked reservation |
| accept after deadline before sweeper | 409, no assignment |
| cancellation vs accept / delivery retry | correct terminal state and exactly-once release |
| offline rider / reconnect | stale excluded, fresh eligible |
| crash/restart worker and relay | eventual dispatch, no duplicate assignment |
| webhook replay/forgery | no duplicate payment, invalid signature rejected |
| illegal transitions and cross-role access | rejected consistently |
| SSE snapshot, update, reconnect | authorized events, no cross-order leak |
| AI real tool and fallback | factual status/ETA, no invented causes |
| batching, surge, rate limits | live functional behavior and invariant preservation |

Run lint, typecheck, unit, integration, contract and concurrency suites in CI. Add k6 scenario: 100 riders, 300 orders over 120 seconds. Assert zero duplicate assignment, zero capacity violations, no unexpected 5xx, report p50/p95/p99 API and dispatch latency, queue lag, assignment success and SSE latency. Not all 300 can be simultaneously assigned to 100 capacity-2 riders; simulator must complete deliveries/free capacity or report remaining queue honestly. Record environment and workload. Never tune production to fake test success.

## 16. G2 — Simulator

`backend/scripts/simulate.ts` accepts BASE_URL, seed, riders (default 100), orders (default 200), duration, speed, optional 300-order evaluation mode. Use public HTTP contract, create actors with exact hook, ping each rider every 5 seconds with jitter, create orders with unique idempotency keys, send signed payment webhook, transition restaurant ACCEPTED/READY, poll offers, accept, simulate movement and pickup/delivery with legal transitions. Include some riders that ignore offers, some go offline and some duplicate requests. Subscribe to sample SSE streams and measure delivery. Use bounded concurrency, deterministic random seed, cleanup timers on exit. Do not directly mutate database to make simulator pass. Output JSON and human summary: created, paid, ready, offered, assigned, delivered, expired, pending, errors, latency and invariant checks (admin endpoint or read-only test query). Exit nonzero on invariant violation. Support local and deployed base URLs; avoid destructive reset of shared deployment.

## 17. Observability and engineering

Structured Pino logs with request_id, order_id, offer_id, job_id, duration; redact authorization, secrets, raw webhook and personal data. Metrics: request rate/errors/latency, location ingestion rate, online riders, queue depth/lag, outbox age, dispatch attempts/timeouts, assignment latency, active SSE clients, payment rejection/replay, AI tool success/fallback, delay reasons and capacity violations. Admin-only metrics or protected Prometheus endpoint. Health live checks process; ready checks DB/Redis and worker heartbeat (document distinction). Graceful shutdown: stop accepting requests, close SSE, drain worker within timeout, close DB/Redis. Configure connection pools and queue concurrency; benchmark rather than guess. Backups, migrations, bounded retries, dead-letter/failed-job inspection and recovery runbook.

## 18. Deployment and configuration

Deploy to a host supporting persistent API and worker processes, managed PostgreSQL and Redis with BullMQ-compatible commands and noeviction policy. Choose hosting based on actual availability/budget; avoid sleep/cold-start during evaluation. Docker multi-stage non-root build, health check, production dependencies, reproducible lockfile. Run migrations as release step (`prisma migrate deploy`), not destructive reset. Use HTTPS, strict CORS if UI exists, correct proxy timeout and SSE buffering settings. Verify worker, relay and sweeper actually run on live host. Keep database/Redis private.

`.env.example` placeholders (no real secrets):
```dotenv
NODE_ENV=development
PORT=3000
DATABASE_URL=
REDIS_URL=
JWT_SECRET=
JWT_ISSUER=tomato-live
JWT_AUDIENCE=tomato-api
PAYMENT_WEBHOOK_SECRET=
WEBHOOK_TOLERANCE_SECONDS=300
ENABLE_EVAL_HOOKS=false
OFFER_TTL_SECONDS=30
RIDER_OFFLINE_SECONDS=60
DISPATCH_RADIUS_KM=3
DISPATCH_MAX_RADIUS_KM=10
WORKER_CONCURRENCY=10
ENABLE_BATCHING=true
ENABLE_SURGE=true
ENABLE_RATE_LIMIT=true
LLM_API_KEY=
LLM_MODEL=
LOG_LEVEL=info
```
Set actual evaluation webhook secret and enable eval hooks in hosting dashboard. Configure LLM provider and model explicitly. Validate env at startup; no insecure production defaults. Gitignore `.env`, keys, logs, node_modules, build outputs. Scan entire git history for secrets before making repo public. Rotate accidentally exposed private secrets. Evaluation secret is intentionally known to evaluator; isolate demo data and disable eval hook after evaluation.

## 19. Documentation deliverables

README.md: problem, live API URL, `/docs`, architecture summary, local prerequisites, Docker Compose setup, migration/seed commands, env configuration, test logins for all four roles (demo only), exact hook and curl examples, full order/payment/dispatch/SSE walkthrough, AI tool examples, simulator commands, measured results, feature status table, limitations and AI usage log/link. Include actual URLs only after verification. Provide npm scripts `dev`, `dev:worker`, `build`, `start`, `start:worker`, `lint`, `typecheck`, `test`, `test:integration`, `test:race`, `simulate`, `smoke`.

ARCHITECTURE.md: Mermaid component/sequence/state diagrams, ER diagram, schema/indexes, transaction lock order, race and expiry handling, outbox recovery, Redis GEO scale, SSE reconnect, ETA assumptions, payment signature/replay, AI grounding, batching/surge algorithms, trade-offs (Postgres vs MongoDB, SSE vs WS, Redis vs PostGIS, monolith vs microservices), failure modes, scaling roadmap. AI_USAGE.md: dated truthful entries for prompts/tasks, generated changes, human review, tests and corrections. No fabricated history.

Optional UI only after backend passes: Swagger is sufficient; if time remains, simple dashboard with order status timeline, map markers or coordinate display, ETA, rider offer controls and ops metrics. Use safe demo data, no extra required frontend steps.

## 20. Five-day execution plan

| Day | Deliverable | Exit gate |
|---|---|---|
| 1 | repo after unlock, Docker, schema, auth, eval actors, orders, OpenAPI | contract and idempotency tests pass |
| 2 | payment, Redis location, outbox, dispatch worker, offers/accept/expiry | concurrency and payment tests pass |
| 3 | SSE, ETA, AI tools and ops classification | end-to-end flow and real tool call pass |
| 4 | simulator, batching, surge, rate limits, CI | 100/300 workload and bonus tests pass |
| 5 | deployment, smoke tests, docs, walkthrough rehearsal | live incognito docs and full remote flow verified |

Commit genuine progress across all five days. Do not backdate commits. If time runs short, prioritize concurrency, state/payment, tracking and mandatory contract before bonuses or UI.

## 21. Walkthrough preparation

**How do you prevent double assignment?** PostgreSQL row locks serialize order/rider mutations, unique constraints prevent duplicate assignments/pending offers, and capacity CHECK plus transactional reservation counters prevent overbooking. BullMQ retries are safe because SQL state is authoritative.

**What happens if a rider accepts after timeout?** The accept transaction compares database time to expires_at even if expiry worker has not run. It rejects with 409; expiry releases reservation once and dispatches next candidate. If accept won before deadline, expiry is a no-op.

**How do location writes scale?** Redis GEO and freshness metadata handle pings without a SQL write per ping; indexed radius queries avoid scanning all riders; TTL/freshness checks exclude offline riders. Fanout only to relevant orders; shard by city/cell if measured demand requires it.

Be ready to explain outbox crash windows, idempotency hash conflicts, raw-body HMAC, SSE reconnection, ETA limitations, AI tool authorization and why reservations count toward capacity. Demonstrate a race test and a real signed webhook rather than relying on slides.

## 22. Final scorecard — mark only after verification

- [ ] API/auth/docs — 10
- [ ] State machine/idempotency — 15
- [ ] Location store/offline — 10
- [ ] Dispatch concurrency — 20
- [ ] Realtime/ETA — 15
- [ ] Payment security — 10
- [ ] Grounded AI support — 10
- [ ] Engineering/tests/deployment/docs — 10
- [ ] Route batching — bonus
- [ ] Surge-aware assignment — bonus
- [ ] Rate limiting — bonus (combined bonus up to 30; individual allocation unspecified)
- [ ] Public repo created after unlock, real commits across five days
- [ ] No secrets in repository/history
- [ ] Live link and `/docs` verified incognito
- [ ] Exact evaluator hooks and webhook secret configured
- [ ] Required tool names checked against any supplementary official contract
- [ ] README, ARCHITECTURE, .env.example, demo logins, AI usage log complete
- [ ] Remote smoke test and measured 100-rider/300-order run recorded

**Definition of done:** a fresh clone starts with documented commands, mandatory and bonus flows work against real dependencies, tests prove concurrency invariants, and the public deployment works without manual database edits. The specification alone does not guarantee evaluation points.
