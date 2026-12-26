# Tomato Live architecture

## Components

```mermaid
flowchart LR
  Client[Customer / Restaurant / Rider] --> API[Express API]
  API --> PG[(PostgreSQL)]
  API --> GEO[(Redis GEO + freshness)]
  PG --> Relay[Outbox relay]
  Relay --> Queue[BullMQ]
  Queue --> Worker[Dispatch / expiry worker]
  Worker --> PG
  Worker --> GEO
  API --> Bus[Redis Pub/Sub]
  Relay --> Bus
  Bus --> SSE[SSE tracking gateway]
  API --> Support[Read-only support orchestrator]
  Support --> PG
  Support --> GEO
  Support --> LLM[Optional OpenAI-compatible provider]
```

The API and worker are separate processes from the same Node image. PostgreSQL is authoritative for actors, menu, orders, money state, offers, assignments, capacity counters, event history and the outbox. Redis is rebuildable for current rider positions, rider freshness, rider-to-order fanout, rate-limit tokens, Pub/Sub and BullMQ. Redis availability is not a substitute for SQL assignment/capacity constraints.

## Order and payment lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: Restaurant owner or admin after payment
  ACCEPTED --> READY: Restaurant owner or admin
  READY --> PICKED_UP: Assigned rider or admin with assignment
  PICKED_UP --> DELIVERED: Assigned rider or admin
  PLACED --> CANCELLED: Customer owner, restaurant owner or admin
  ACCEPTED --> CANCELLED: Restaurant owner or admin
  READY --> CANCELLED: Restaurant owner or admin
```

Payment (`PENDING`, `PAID`, `FAILED`, `REFUND_PENDING`, `REFUNDED`) is separate. A paid cancellation requires a refund and enters `REFUND_PENDING`; no external refund processor exists. Repeated same-status requests return current state without duplicate history or counter effects. Other invalid transitions are 409.

Amounts are integer minor units end-to-end. Order totals are calculated from active menu prices in PostgreSQL and immutable price snapshots are copied to `order_items`.

Restaurant and admin cancellations require a nonblank reason. The owning customer can cancel only before acceptance. Cancellation and pickup compete for the same order lock.

## Data integrity and transaction rules

Each evaluator actor request creates fresh user IDs, restaurant IDs, rider IDs and tokens. Evaluator runs share one geographic rider index and demand pool. Requests in overlapping areas can compete for the same riders. For independent comparisons, use separate disposable services or geographically distant cohorts. The AWS public demo has its own PostgreSQL, Redis, worker, API and signing configuration.

Prisma's schema is in `backend/prisma/schema.prisma`; `backend/prisma/migrations/20261221000000_init/migration.sql` adds the partial indexes and checks Prisma cannot represent.

- A customer-scoped unique idempotency key stores a SHA-256 hash of normalized validated input and the original response. Order, items, event, outbox, and key are committed in one transaction. A concurrent unique-key loser reads the committed response; a changed payload receives 409.
- `offers_one_pending_per_order_idx` allows only one pending offer per order. `assignments_order_id_key` allows one assignment history row per order. The rider CHECK guarantees `active_count + reserved_count <= capacity`, with non-negative counters.
- A pending offer increments `reserved_count` in the same PostgreSQL transaction as offer creation. Accept atomically converts one reservation to one active assignment. Expiry/revocation releases the reservation once. Delivery/cancellation releases active capacity once using `released_at`.
- State changes lock the order row. Dispatch, accept, expiry and terminal transitions use lock order `order -> rider -> offer`; rider IDs and offer IDs are sorted when multiple rows are involved. A DB clock determines offer validity and expiry. All SQL values are parameterized.
- Unique constraints, not process locks or Redis locks, are the final duplicate-work and capacity safeguards.

## Dispatch, queues and recovery

```mermaid
sequenceDiagram
  Restaurant->>API: READY
  API->>PostgreSQL: status + order_event + outbox transaction
  Relay->>PostgreSQL: claim rows with SKIP LOCKED
  Relay->>BullMQ: deterministic outbox job ID
  Worker->>Redis: GEOSEARCH nearby riders
  Worker->>PostgreSQL: lock order, lock rider, reserve + pending offer
  Worker->>PostgreSQL: persist expiry job in outbox
  Relay->>BullMQ: delayed expiry job
  Rider->>API: accept offer
  API->>PostgreSQL: lock order/rider/offer, check DB-clock deadline
  API->>PostgreSQL: assignment + counters + event + outbox
```

The outbox relay selects unpublished rows in a short SQL transaction and performs queue/publish I/O after releasing row locks. It marks a row published only after enqueue/publish success. If it crashes between publish and marking, the deterministic job ID helps deduplicate retained BullMQ jobs. Concurrent relays may select the same rows after lock release. Pub/Sub messages can be repeated. BullMQ retries bounded failures. The worker periodically expires overdue offers, redispatches stranded READY orders and rebuilds rider-to-order tracking mappings after restart.

Candidate selection reads radius-bounded GEO matches and fetches freshness, positions and rider state in bulk. Ineligible near riders cannot exhaust a fixed 200-entry shortlist. Dispatch tries the configured near radius first, then expands to 5 km and the configured maximum. Attempts and timed-out riders are persisted; alternatives are preferred before retrying recently timed-out riders. No DB lock is held during Redis calls, provider calls, sleeps or queue work.

## Location, batching, surge

Redis GEO member values are rider UUIDs; coordinates are always passed longitude then latitude. A Lua script atomically rejects out-of-order client timestamps and updates GEO, last-seen sorted set and rider coordinate metadata. Server receipt time drives the 60-second default offline threshold. A 5-second cleanup Lua script rechecks and removes stale locations without removing active assignments; rider reconnection becomes eligible after the next valid ping.

An active rider-to-order Redis set feeds only relevant SSE channels, avoiding a SQL write for each location ping. Active order route metadata is rebuilt from SQL on worker startup. Redis locations themselves are intentionally ephemeral; riders must ping again after Redis loss.

Route batching is feature-flagged and capped at two active orders per rider, regardless of higher configured capacity. A second pickup/dropoff is inserted while preserving pickup-before-dropoff order and a 1.5 km total detour cap; the first active customer's added route distance is capped to approximately five minutes at the ETA model speed. Compatibility is recalculated at acceptance while the rider row is locked. The chosen stop sequence and version are persisted and stops are removed as deliveries progress.

Surge scoring changes only dispatch priority. For each candidate, count READY unassigned restaurants by order within 2 km and sum available slots of fresh, available candidates within 2 km. Slots are limited by the batch cap and reduced by assigned and reserved work. Each excess order adds 0.1 km up to 0.5 km. After 60 seconds since the order update the penalty is zero. No supply triggers durable retry. Admin metrics expose the last successful offer decision cached for one hour. This uses a snapshot and pairwise distances, with quadratic worst-case candidate cost.

## SSE and ETA

The tracking route authenticates and checks ownership before opening a stream. It subscribes before taking a DB/Redis snapshot, buffers events during snapshot generation, deduplicates versioned status events, replays durable `order_events` after `Last-Event-ID`, sends 15-second heartbeats and closes on disconnect/shutdown. Redis Pub/Sub is lossy; clients reconnect with durable status replay and a fresh snapshot. Location updates are best-effort. Per-customer connection count is capped and slow consumers are disconnected after sustained backpressure.

ETA sums Haversine legs through the selected drop in the remaining route plan. It adds 0.083 km equivalent per pickup, applies a 1.25 road multiplier and assumes 20 km/h. With no plan it falls back to direct legs. Active pings read one SQL plan per rider. SSE snapshots, moving updates and support share remainingEta. The customer list overlays newer tracking versions. Stale events clear displayed location and ETA.

## Payment security

The webhook route uses a 64 KiB route-specific raw parser before JSON parsing. It strictly parses the signature header, checks integer timestamp tolerance, computes HMAC-SHA256 over exact timestamp and raw bytes, and compares equal-length buffers with `timingSafeEqual`. Event ID, payload hash, paid-state transition, event history and outbox work are transactionally recorded. Exact event replay is acknowledged without side effects; same event ID with changed bytes is 409. A new success event for a paid order cannot credit it twice.

The competition brief publishes the test signing fixture. The evaluator reads it from the hosting environment. It is public and suitable only for synthetic competition payments. The demo uses separate credentials.

## Grounded support

Hosted support runs with external inference disabled. After ownership checks, deterministic routing runs the same named handlers as the provider adapter against one SQL/Redis snapshot. Status, ETA and delay classification populate the required response fields. Delay and ETA questions lead with the relevant result. Location questions also invoke the location handler, which withholds stale or terminal coordinates. Only an admin requesting a trace sees the executed tool names. The response stays in fallback mode. Live external inference remains unverified.

Support ownership is verified before any model request. The optional OpenAI-compatible adapter is limited to four read-only functions (`get_order_status`, `get_rider_location`, `get_order_eta`, `classify_delay_reason`) bound to the already-authorized order. There is no model-controlled SQL, arbitrary order ID, or write tool. The answer's status, ETA, and reason are rendered from server-computed facts; provider failure returns the same verified facts with `mode: "fallback"`. Delay classification distinguishes observed state from inferred evidence and never invents traffic/weather.

## Rate limiting and health

An atomic Redis Lua token bucket is shared across API processes using the same Redis instance. It is scoped by route category and actor, or IP for unauthenticated requests. Hosted mode trusts one proxy hop. The limiter returns 503 on a Redis command error, although connection retries may delay a response. Health probes are exempt. Tracking allows five streams per actor and 28 per hosted process. `/health/live` checks the API process. `/health/ready` checks the database, Redis and worker health.

Pino HTTP logs include generated request IDs and redact authorization and webhook signature headers. Admin endpoints expose aggregate order, online-rider and outbox metrics plus delay reason counts. Full Prometheus histograms, alert delivery, distributed traces and external dead-letter tooling are not included yet.

## Trade-offs and limitations

- **PostgreSQL vs MongoDB:** orders, money, unique constraints, row locks and multi-record capacity updates need strong transactions and relational constraints; PostgreSQL is the source of truth.
- **SSE vs WebSockets:** tracking is mostly server-to-client; SSE has simple HTTP reconnection and `Last-Event-ID`. Redis Pub/Sub is not durable, so only status replay is guaranteed.
- **Redis GEO vs PostGIS:** GEO supports the current bounded near-rider lookup and rapid pings without SQL writes. PostGIS becomes appropriate for richer route geometry/cell analytics.
- **Modular monolith vs microservices:** API, worker, payment, dispatch and support share one schema and deployment artifact; splitting now would add distributed transaction and operational overhead without measured need.
- **Recovery limits.** Database outages can fail requests and queue jobs. Redis outages can delay rate limiting, dispatch and tracking. Workers retry unpublished outbox rows and reconcile stranded READY orders and expired offers. Support falls back to verified facts if the optional provider fails.
- **Operational limits.** Fresh migration, concurrency tests and public HTTPS checks have passed. Long-duration SSE behavior, backup restoration and sustained peak throughput remain separate validation tasks. See [dated AWS results](AWS_TEST_RESULTS.md).

The provider can call only empty-argument tools for an already authorized order. The second response must match one of the server-generated factual replies. Unrecognized prose falls back. The pickup delay grace is ten minutes from assignment. The worker loopback probe checks both consumers, relay progress, database and cache. Nginx resolves the API service through Docker DNS.

## Single-container Render deployment

The static frontend reads VITE_API_BASE_URL at build time. Render terminates HTTPS. The Docker image in backend/Dockerfile.render runs a Node supervisor as PID 1. It validates hosted settings, runs Prisma migrate deploy on DIRECT_URL or DATABASE_URL, then spawns the API on 0.0.0.0:$PORT and the BullMQ consumer on a separate process. The worker probe binds only to loopback port 3001. Hosted /health/ready checks PostgreSQL, Redis, the worker heartbeat and its live probe including queue consumers and outbox progress. Unexpected child exit stops its sibling and exits nonzero. SIGTERM drains both with a 20-second escalation deadline. The host must restart failed instances.

Each long-running process gets four Prisma pool slots. Two BullMQ workers share the ordinary queue connection and retain dedicated blocking connections. Successful and failed job histories are capped at 100 and 200 per queue. A process-wide 28-stream ceiling complements per-customer limits because each SSE subscriber needs Redis capacity. Authenticated fetch streams retain heartbeat, no-transform, flush and replay behavior. Redis reconnect rebuilds active tracking links from PostgreSQL. Reconciliation can requeue READY orders and expire stale pending offers. Lost location data requires fresh pings. Session state, queue history, rate buckets and live reports are ephemeral.

HOSTED_MODE selects access per API process. AWS runs a competition API and a separate portfolio API behind one proxy. Competition enables public evaluator fixtures and pauses public runs. Portfolio exposes the three dashboard sections. Its internal fixture requests require loopback, the local Host and a per-process random key. The public evaluation endpoint is disabled. The hosted demo requires the configured exact Origin, a demo header and a random session identifier kept in sessionStorage. The server stores its digest for one sliding hour. No actor JWT reaches the browser. An active run has a Redis lease, isolated rider membership, a deadline and cleanup. Runs allow up to 20 orders, 10 riders, 10 customers, four restaurants, two slots, 90 seconds and two orders per second. Limits include four starts per minute per client with token refill and 40 starts per UTC day across the instance. Quotas reset on Key Value loss. Public order data persists and requires storage monitoring. The hosted throttle scenario uses one server. The local scenario retains its replica check.

The portfolio relay checks for a demo lock each second and scans idle outbox rows about every ten seconds. Reconciliation runs every 30 seconds. Hidden or idle hosted tabs pause polling. Readiness and background work still use PostgreSQL while the instance is awake. See [Render operations](RENDER_DEPLOYMENT.md) for shared budgets, mode changes and database migration.

## Dispatch Control Center

The regular CLI and dashboard share backend/scripts/simulation.ts. backend/scripts/simulate.ts supplies existing CLI options and process signals. backend/src/modules/control.ts supplies a fixed loopback API target, validated settings, an AbortController and telemetry callbacks. Actor generation uses the evaluator hook with opt-in menu IDs. The runner calls the same customer, restaurant, rider, signed webhook and SSE endpoints as an external client. No order transition or dispatch rule lives in the browser.

The control profile layers compose.control.yaml over compose.audit.yaml and runs a second private API for the token-bucket scenario. Existing management mutations require a valid admin JWT. The isolated development stack also enables ENABLE_SIMULATION_DEMO with rate limiting, ENABLE_CONTROL_CENTER and ENABLE_EVAL_HOOKS. A separate /api/control/demo router requires a loopback host and custom header, validates the browser origin on writes and rejects cross-site requests. A random HttpOnly SameSite=Strict session cookie is scoped to this path. Its SHA-256 digest identifies the session in Redis with a sliding one-hour expiry. Run ownership stays in memory. Each ask resolves an order inside that session's run and uses a server-side customer token for the existing support API. No login, actor creation response or signing secret passes through the dashboard. Existing evaluation and admin routes retain their own access rules. Keep this development environment on loopback because the evaluator actor hook and seeded test accounts remain available.

A Redis NX lease and a process-local active run prevent overlap. A short-lived Redis membership record partitions control riders and customers from other local dispatch candidates and demand. The local control and hosted portfolio workers consult this record. No feature is toggled globally during a run. The API controls one bounded workload and keeps 24 reports on the demo profile and 20 otherwise in memory. A 30-minute lease expires after abnormal shutdown. Restarting the management API loses history and can orphan generated work. Stop through the UI first.

backend/src/modules/monitor.ts reads a repeatable-read PostgreSQL snapshot of the generated customer and rider IDs, then reads Redis coordinates and freshness. It checks active and reserved counters against underlying rows. Queue failures are matched by run order and offer IDs among the most recent 500 retained failures per queue. One-second samples and browser polling can skip very short transitions. Order event history remains authoritative. Completion freezes the sample before isolated cleanup. Tokens never enter the returned run DTO. The bounded HTTP feed excludes normal repeated ping and poll noise.

backend/src/modules/scenarios.ts drives live API and database assertions. The late-acceptance branch now records TIMED_OUT inside the same locked transaction as expiry and reservation release. This matches worker expiry and ensures retry selection knows which rider just timed out. Worker crash and dependency testing remain separate from browser operations.
