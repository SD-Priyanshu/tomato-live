# Tomato Live pre-deployment audit

23 December 2026 · Baseline `1337905` plus local fixes · [Competition brief](PROBLEM_STATEMENT.md)

**NO-GO for final submission. GO for an isolated HTTPS staging deployment.** The local release build delivered 300 orders in 77.480 seconds with 100 moving riders. No public deployment URL was available to test. The public repository shows commits on two of the requested five days. Live model inference was deliberately disabled.

## Competition scorecard

PASS means observed locally under the specified conditions. PARTIAL identifies an unverified or incomplete component. FAIL identifies an unmet submission condition. Points are an engineering estimate, subject to the organizers' scoring and eligibility rules.

| Requirement | Result | Estimate | Evidence |
|---|---|---:|---|
| M1 API, JWT, validation and roles | PASS | 9/10 | HS256, issuer, audience, expiry and four roles. Verified missing credentials, ownership, wrong role, malformed JSON, payload limits and corrected GEO validation. Swagger rendered 19 operations. Some nested schemas are sparse. |
| M2 State and idempotency | PASS | 15/15 | Concurrent same-key creation returned one order. Changed payload, illegal transitions and unpaid acceptance rejected. Cancellation versus pickup and reservation release tested. |
| M3 Locations | PASS | 10/10 | Redis GEOADD, sorted freshness and metadata update together in Lua. Real 60-second offline and reconnect scenarios passed. All 100 riders sent repeated pings. |
| M4 Concurrent dispatch | PASS | 19/20 | Transactional outbox, BullMQ, nearest eligible rider, database timestamps, 30-second timeout, retry, six simultaneous accepts and recovery passed. Both load runs met the target. Surge can change the closest-distance ranking. |
| M5 Realtime tracking | PASS | 14/15 | Authenticated SSE snapshot, live location, status, changed ETA, reconnect, delivery and multi-stop ETA passed. The external TLS proxy remains untested. |
| M6 Payments | PASS | 10/10 | Raw-body signature, timestamp, amount, replay and state enforcement verified. Identical retries acknowledge without a second effect. |
| M7 AI support | PARTIAL | 7/10 | Four tools exercised with mocked responses. Actual database and Redis answers, ownership, delay classification and fallback passed. No real model call. |
| Engineering | PARTIAL | 8/10 | Local builds, both Docker profiles, migration, CI baseline, browser, worker and documentation checked. No public release verification. |
| G1 Dispatch race integration tests | PASS | Included | Duplicate dispatch, concurrent acceptance, capacity and cancellation races. |
| G2 Simulator | PASS | Included | 200 orders and 100 moving riders through production-mode HTTP. |
| Bonus batching | PASS | | Four ordered stops, first-customer detour constraint, incompatible route and third assignment refusal, independent ETA sum. |
| Bonus surge | PASS | | Local demand and free slots affected a persisted assignment. Surge-on/off comparison passed. |
| Bonus distributed throttling | PASS | | Two APIs shared a Redis token bucket. 12 of 72 rapid pings throttled in recovery test, then refill succeeded. |

**Estimated base 92/100. Potential bonus +30/30** if accepted in the live evaluation. The brief groups all three bonuses under a single +30 cap. Neither score is an official award.

## Measured performance

The isolated production API and worker used PostgreSQL 17 and Redis 7. A separate Node process inside the API container invoked the repository's `runSimulation` through `http://web` and Nginx. It used the dashboard callback mode, 100 moving riders, five restaurants, 20 customers, capacity two, no ignored offers, no offline riders, seed 20261221 and four order starts per second. Actor setup, creation, signed payments, status updates, polling, acceptance and delivery used HTTP. The measurement callback read the resulting records. No direct database inserts of workload orders.

| Final build | 200 orders | 300 orders |
|---|---:|---:|
| Completed / paid / assigned | 200 / 200 / 200 | 300 / 300 / 300 |
| Elapsed including setup and drain | 52.546 s | 77.480 s |
| Start through injection end | 49.948 s | 74.875 s |
| Drain | 2.598 s | 2.605 s |
| First creation to last delivery, SQL | 51.918 s | 76.883 s |
| READY to first offer p50 | 88 ms | 110 ms |
| READY to first offer p95 | 244 ms | 167 ms |
| READY to first offer p99 | 282 ms | 253 ms |
| Riders posting locations / minimum successful posts per rider | 100 / 11 | 100 / 16 |
| Duplicate assignments / capacity violations / mismatched counters | 0 / 0 / 0 | 0 / 0 / 0 |
| Failed dispatch / expiry jobs | 0 / 0 | 0 / 0 |
| Pending orders / pending offers / expired offers | 0 / 0 / 0 | 0 / 0 / 0 |
| Workflow errors / cancellations | 0 / 0 | 0 / 0 |
| Sampled SSE deliveries / streams | 1 / 1 | 1 / 1 |

Separate SQL grouped the workload order IDs from idempotency rows and checked the first offer against the STATUS_READY event using discrete percentiles. Every workload order had exactly one assignment. The capacity check constraint applies on writes. The final query found no unpublished outbox rows, and both failed-job sets were empty. No offer deadline deviated from 30 seconds by more than 2 ms. Dispatch latency measures reservation, not human acceptance.

Before fixes, the 200-order run took 52.558 s with 121/166/234 ms dispatch percentiles. The 300-order run took 77.468 s with 183/235/261 ms. Both had zero invariant or workflow failures. These are separate runs, not evidence of a performance improvement. The final restart-policy change was verified separately afterward.

The two-minute criterion was tested by completing 300 orders within 120 seconds. These were accelerated synthetic deliveries on one machine, not a full 120-second constant-arrival test, a real road-time model or the organizers' private simulator. The standalone k6 script posts fixed coordinates. It was not used as moving-rider evidence. The dashboard runner targets five seconds per cycle and posts an extra point on delivery. Standalone CLI mode adds 0–1 second of jitter after work.

## Exact API contract

The brief explicitly fixes the actor, offers, payment and order fields. Other fields and statuses below describe the tested implementation where the brief leaves details open. All protected routes use a bearer JWT. IDs are UUIDs. Standard API errors contain `error.code`, `message`, `request_id` and `details` inside the error object. Missing or invalid authentication yields 401, denied ownership or role 403, invalid input 400, missing resources generally 404, conflicts 409, oversized parsed bodies 413 and rate limits 429 with Retry-After.

| Method and path | Access and input | Success and observed checks |
|---|---|---|
| POST /api/auth/login | Public email and password | 200 token and actor. No production seed required for generated actors. |
| POST /api/eval/actors | Public only with ENABLE_EVAL_HOOKS=true. JSON riders 0–100, restaurants 1–20, customers 1–100, near {lat,lng}, rider_capacity 1–10. Tested with 2. | 201 riders [{id,token,capacity}], restaurants and customers [{id,token}]. No extra menu data by default. X-Include-Menu true adds menu_items. Disabled hook mounts a 404 handler. |
| GET /api/restaurants | Customer or admin | 200 restaurants with active menu_items. Used to create an order after the exact default actor request. |
| POST /api/orders | Customer. Idempotency-Key 1–128 chars. restaurant_id, items [{menu_item_id,quantity}], delivery_location {lat,lng}. | 201 {id,status,total}. Stored menu prices, integer minor units. Exact replay returns the original 201. Different payload with the same customer/key gives 409. |
| GET /api/orders/:id | Owner, owning restaurant, assigned rider or admin | 200 id, status, total, payment_status and version. Another customer received 403. |
| POST /api/orders/:id/status | Authorized actor. JSON status and optional reason. | 200 id, status and total. Same current status is a no-op for a scoped actor. Invalid transition gives 409. |
| POST /api/riders/:id/location | Own rider. lat, lng and optional timestamp in Unix milliseconds within 30 seconds. | 200 received and server_time. Older samples conflict. Unsupported GEO latitudes now give 400. |
| GET /api/riders/:id/offers | Own rider | 200 {offers:[{offer_id,order_id}]} restricted to pending, unexpired offers. |
| POST /api/riders/:id/offers/:offerId/accept | Own rider, no body needed | 200 order_id, rider_id, status READY. Same accepted offer is idempotent. Expired offer gives 409. |
| GET /api/orders/:id/track | Owning customer or admin, optional Last-Event-ID | 200 text/event-stream. Snapshot, status, rider_location, eta, tracking_stale and delivered. Other customer denied. |
| POST /api/payments/webhook | Public signed JSON, no bearer. id, type payment.succeeded, data {order_id,amount}. | 200 received and result. Forged or stale 401. Amount mismatch or modified event replay 409. Duplicate identical event gives already_processed. |
| POST /api/support/ask | Owning customer or admin. question 1–1000 characters, optional order_id. | 200 answer, order_id, status, eta_seconds, delay_reason, as_of and mode. Missing ID asks for clarification. Cross-customer access denied. |
| GET /api/ops/delays | Admin only | 200 counts, sample_size, generated_at. Aggregates up to 500 active orders. |
| GET /docs and /openapi.json | Public | 200 Swagger UI and OpenAPI 3.0.3. All path variables declared. |
| GET /health/live and /health/ready | Public | 200 for live and ready. Dependency failure tests covered readiness failure. |

The payment signature is `X-Signature: t=<Unix seconds>,v1=<64 hex digits>`. It covers the ASCII timestamp, a period and the original request bytes using HMAC-SHA256. The default tolerance is 300 seconds. A formatted body passed. Changing whitespace without recomputing the signature failed. The public competition fixture is specified in the brief and must never protect real funds.

Orders progress through PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Restaurant owner or admin accepts only after payment and marks ready. Assigned rider or admin picks up and delivers. Customer cancellation is restricted to PLACED. Restaurant/admin cancellation requires a reason before pickup. Paid cancellations mark REFUND_PENDING. No real refund processor is implied.

Dispatch uses Redis GEOSEARCH, freshness and slot checks, then PostgreSQL row locks, a partial unique pending-offer index, a unique assignment per order and a slot-count constraint. The worker rechecks the database clock on acceptance. A late attempt releases the reservation and records a retry. The default search expands from 3 to 5 to 10 km. Surge may add up to 0.5 km of scarcity cost, so pure nearest-distance ordering applies when penalties are equal or disabled.

## Test evidence and scope

| Check | Status | Observed result |
|---|---|---|
| Backend lint, type check, production build | PASS | npm run lint, typecheck and build succeeded, including Prisma generation. |
| Frontend lint, type check, production build | PASS | tsc --noEmit and npm run build passed. The frontend lacks a lint script. Ran the installed backend ESLint configuration against frontend TS, TSX and vite.config.ts. No React-specific lint rules were tested. |
| Unit and AI regression | PASS | 25/25 unit tests, including 20 support tests. Separate 20/20 support rerun. |
| PostgreSQL and Redis integration | PASS | First pass 15 passed. Final pass 16 passed after adding the OpenAPI and GEO regression. Both skipped the single live provider test. |
| Docker, migrations and probes | PASS | Two project builds, fresh database deploy and repeat deploy. One completed migration. Redis PONG, API readiness 200, worker probe healthy, nginx -t passed. |
| Browser to database | PASS | Headless Edge used custom inputs for five riders, three restaurants, two customers, eight orders, 12 seconds and capacity two. Eight paid, assigned, picked up and delivered. Seven stream events, p95 270 ms on the full run and 262 ms on the repeat. |
| Scenario outcomes | PASS | 21/21 passed in the full browser run. Race and replay also passed after rebuild. Inputs and assertions checked against backend responses and persisted state. |
| Worker interruption | PASS | After SIGKILL in the control project, READY produced no offer while the worker was down. Restart produced one offer and one reservation. Cancellation released it. The updated evaluator automatically restarted its worker after process exit, restart count increased by one and another signed order completed. |
| SSE | PASS | Real snapshot, movement, status, ETA, reconnect and final delivery. Proxy disables buffering, API sends 15-second heartbeats and supports replay of up to 100 persisted events. Public TLS timeouts untested. |
| M7 live inference | PARTIAL | No model or external inference request. All four mock calls verified. No eligibility or live model-quality claim. |

The 21 passing scenario keys were nearest, idempotency, race, full, empty, offline, return, ignore, retry, late, invalid, replay, signature, tracking, batch, detour, third, eta, surge, limit and support. The offline and return tests waited through the actual 60-second deadline. The expiry cases waited for the persisted 30-second deadline.

The browser test inspected navigation, custom form data, changing Leaflet SVG paths, order activity, stop, mobile overflow, storage, session isolation, technical details, AI Support and scenario cards. External browser requests were blocked, so map tile availability was not evaluated. The active React entry renders Control. The UI polls the run snapshot. PostgreSQL events, offers and assignments plus Redis freshness and BullMQ failures populate the metrics. Backend scenario assertions run before PASS and can be overridden by invariant failures. The browser does not calculate dispatch outcomes.

The demo profile is deliberately restricted to local development. It requires evaluation hooks, control mode, simulation mode and rate limiting. The temporary test proxy translated the isolated browser origin to the expected loopback origin on port 15173, preserving the negative-origin test. Customer support uses a server-side scoped identity. The UI receives an HttpOnly SameSite=Strict session cookie. No privileged bearer, signing secret or stored actor token appeared in the browser checks or static bundle scan. This does not make the public evaluation actor hook private.

The simulator caps the demo at 100 riders, 300 orders, 20 restaurants, 100 customers, capacity two, 300 seconds, 10 starts/second and one active run. Reports are in-memory and capped at 24. Demo mutations require a loopback host, the approved origin and a custom header. The evaluator returned 403 for demo session creation as intended. Do not expose a development server to make this UI public.

Support tools are `get_order_status`, `get_rider_location`, `get_order_eta` and `classify_delay_reason`. The server restricts tool arguments to the authorized order, limits the first reply to 1–4 calls and accepts only server-generated final text. Tests rejected invented claims, foreign arguments and unknown functions. Timeout and provider 429 returned verified fallback. Actual orders confirmed fresh location and paid details while active and unavailable location after delivery. Admin delay aggregates responded successfully. The direct support limit is 20/minute per actor. Provider deadlines are 12 seconds per call, control deadline 28 seconds and browser support deadline 32 seconds.

## Release gates and risks

| Priority | Status | Finding and required action |
|---|---|---|
| Critical | FAIL | No public HTTPS URL was supplied or verified. Publish the isolated evaluation API and test /docs, /health/ready, the signed workflow and a cross-proxy SSE stream from a clean external browser. |
| Critical | FAIL | Public default branch history has four commits on 22–23 December 2026, two distinct dates. The brief asks for commits across five days. Confirm eligibility with organizers. Preserve authentic history. |
| Critical | PARTIAL | GitHub anonymously reported a public repository created 22 December 2026 at 10:18:39 UTC. No authoritative unlock timestamp was supplied to compare. The CI workflow succeeded on 1337905. The local fixes have not been committed or run by GitHub. |
| Medium | PARTIAL | M7 external model capability unverified. Keep inference disabled until eligibility is established. |
| Medium | PARTIAL | The public actor hook is intentionally unauthenticated and can create many records. Its application limit is 1,000 calls/minute, and proxy IPs can share a bucket. Use a dedicated, short-lived evaluator with ingress limits, storage alerts and no real users. Remove access after judging. |
| Medium | PARTIAL | npm audit reported two moderate backend entries, BullMQ 5.81.6 and its cron-parser 4.9.0 dependency, from [one advisory](https://github.com/advisories/GHSA-r9w7-75q6-r884). No user-defined cron schedules were found. npm proposed a major BullMQ change. Test that upgrade separately. No high or critical npm findings. Frontend reported zero. Image OS packages were not scanned. |
| Medium | PARTIAL | Existing Compose network credentials are development defaults. Restrict the evaluator to synthetic data on a trusted isolated host. Use separately managed database credentials, backups, monitoring and restore tests for any lasting deployment. |
| Low | PARTIAL | README setup, example environment, demo logins, feature notes, architecture diagram, data model, trade-offs and AI usage log exist. Some OpenAPI bodies describe only top-level fields. Browser tooling is external to the lockfile. CI uses correct backend/frontend paths but omits browser, Docker, frontend lint and load jobs. |
| Low | PASS | Git tracks the reorganized sources, lockfiles and .env.example. No tracked node_modules, dist, local env, key, log or build cache was found. A local scan of 248 reachable Git objects found zero matches for tested private local values or common high-confidence credential patterns. This is a bounded scan, not a guarantee about deleted refs or remote copies. Public test fixtures are intentionally documented. |

### Fixes made and retested

- The base API env_file initially passed the local provider key to the evaluation container even when using a different interpolation file. The evaluator now resets env_file and uses explicit settings. Final resolved API and worker had zero LLM variables. The app's default keeps inference off.
- Five OpenAPI paths lacked six required parameter declarations. All were added, with regression coverage. See [OpenAPI path templating](https://spec.openapis.org/oas/v3.0.3.html#path-templating).
- A rider latitude of 90 caused HTTP 500. Rider and evaluator input now respect the [Redis GEO latitude range](https://redis.io/docs/latest/commands/geoadd/), including generated restaurant offsets. Retest returned 400.
- The evaluator had no process restart policy. Its five long-running services now use unless-stopped. Migration remains a one-shot job.

## Simplest deployment

Use a single dedicated Linux VM with Docker Compose, a host TLS reverse proxy and durable disk. Run one Nginx web service, one API, one persistent worker, PostgreSQL 17 and Redis 7 on the private Compose network. No extra replica is needed for ordinary evaluation. This is a single-host design with a single point of failure.

1. Install Docker and Compose supporting `!reset` (tested with Compose 5.8.1). Point DNS at the host, issue a trusted certificate and expose only HTTPS plus any required certificate challenge port. Allow only the proxy to access the published web port. Block direct web port access at the host or cloud firewall, including Docker-published traffic.
2. Use a new project name, empty PostgreSQL and Redis volumes, and the audited working tree including these fixes. Keep Redis AOF and noeviction. Retain private access for both data services. Do not load development demo accounts.
3. In an ignored deployment environment file set EVAL_JWT_SECRET to a fresh random secret of at least 32 characters, EVAL_ORIGIN to the exact HTTPS origin without a trailing slash, PAYMENT_WEBHOOK_SECRET to the evaluator fixture in PROBLEM_STATEMENT.md and WEB_HOST_PORT to an available port. Supply no provider credentials. Keep ENABLE_BATCHING and ENABLE_SURGE true. The overlay sets production mode, evaluation hooks, rate limits, 30-second offers and 60-second offline detection. The API and worker use internal PostgreSQL and Redis URLs.
4. From the repository root run the following after creating that environment file. Compose builds the two folders and runs Prisma migrate deploy before the API and worker start.

```sh
docker compose --env-file .env.evaluation -p tomato-eval -f compose.yaml -f compose.eval.yaml up -d --build --wait
docker compose --env-file .env.evaluation -p tomato-eval -f compose.yaml -f compose.eval.yaml ps -a
```

5. Route /api, /docs, /openapi.json and /health to Nginx. Use /docs as the public landing page or redirect / there at the TLS proxy. The shipped simulation at / is local-only. Preserve raw webhook bytes, Authorization and Last-Event-ID. Use HTTP/1.1 upstream, no SSE buffering or caching and a long stream timeout. Probe /health/ready before traffic. Check worker loopback /ready on port 3001. Monitor queue failures, outbox backlog, database storage and heartbeat.
6. Verify from an incognito browser and a separate network. Check both authorized and denied CORS origins, fixture actors, order creation, payment, dispatch, stream continuity and support mode. Update the README with the actual link only after that check. Disable the public evaluator or tear it down after the competition.

## Isolation and provenance

All writes were confined to fresh preflight databases, Redis namespaces and synthetic actors. The control stack used temporary alternate ports and a second API for the distributed test. Integration suites used separate databases and Redis logical databases 15 and 14. The production test used a loopback-only web port. Both preflight Compose projects were stopped after verification. Existing development services stayed running. No volumes were removed, no Git history was changed and no deployment was performed.
