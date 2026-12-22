# Local test record | 2026-12-22

## Stack repair

The worker inherited Dockerfile's API-only port 3000 check. src/worker.ts now serves loopback /ready on 3001. It requires both BullMQ consumers running and unpaused, ready queue connections, a successful relay cycle within 15 seconds, Redis PING and PostgreSQL SELECT 1. Compose checks it every ten seconds with a three-second timeout. API HTTP liveness remains unchanged. The build and runtime now share Debian OpenSSL. Runtime reported 3.0.22 and no OpenSSL warning matched migration, API or worker logs.

Migration exited 0. Both API and worker depend on successful migration and healthy Redis. Migration waits on PostgreSQL. API port 3000 failed to bind independently of worker health. Port 5173 also answered before Docker web started. Configurable mappings persisted locally in ignored .env as API_HOST_PORT=3300 and WEB_HOST_PORT=5517. Original PostgreSQL and Redis volumes preserved. No Git operations changing history.

docker compose up -d --build --wait succeeded after repairs. API, worker, PostgreSQL and Redis healthy, web running. API /health/live and /health/ready, Swagger /docs/, frontend root and proxied readiness returned 200. A subsequent API recreation initially caused Nginx 502. web/nginx.conf now resolves Docker DNS every five seconds and Compose restarts web on managed API updates. nginx -t passed. After docker compose up -d --no-deps --force-recreate --wait api, proxied readiness returned true after seven seconds.

## Isolation and commands

QA project tomatoqa22 used independent storage, localhost API 13000, web 15173, PostgreSQL 15432 and Redis 16379. Integration suite used qa_suite database and Redis DB 14. QA services and secondary replica stopped afterward, volumes retained. Main stack left running. compose.audit.yaml requires a temporary AUDIT_JWT_SECRET and evaluator PAYMENT_WEBHOOK_SECRET. Use a fresh project and unused ports for clean reruns. Never point fixture cleanup at main data.

- npm test passed 4/4. npm run test:integration passed 10/10 after migration. npm run typecheck and final npm run lint clean. Worker compilation initially failed on unsupported BullMQ client ping and was corrected to connection status plus Redis PING.
- Integration cases covered role dashboards, mock-payment ownership and production restriction, concurrent idempotency and conflicting payloads, cross-owner and illegal transitions, signed replay, stale signature, wrong amount, capacity, late acceptance, SSE auth, snapshot and async lifecycle including release.
- Independent HTTP probes used scripts/audit-local.mjs logic and additional temporary scenarios. Saved diagnostic was converted from CommonJS to ESM and reads the evaluator secret from environment after execution. Syntax and lint checked after conversion. It prints observations rather than asserting them. Use only against fresh disposable QA.
- QA seed then four demo logins through web returned 200, orders 200 for all, ops metrics and delays 200 for admin and 403 for other three. Full browser workflows unverified.

## Workload evidence

First run used node dist/scripts/simulate.js --evaluation with DURATION_SECONDS=108. Second used an in-memory variant of compiled simulator with ORDERS=300, DURATION_SECONDS=95, distinct latitude and offline/ignore branches set false. No simulator source changes. SQL grouped by delivery latitude, measured from first order created_at, joined STATUS_READY and STATUS_DELIVERED events and earliest offers.created_at. Window excludes actor setup. Both include a post-creation drain. Times are local observations, not production guarantees.

|Measure|Stock behavior|All moving|
|---|---:|---:|
|Riders created / moving|100 / 92|100 / 100|
|Created, paid, READY by 120 s|300 each|300 each|
|Creation span|107.317 s|94.580 s|
|Delivered by 120 s / outstanding|294 / 6|300 / 0|
|Final assigned / delivered / pending|300 / 300 / 0|300 / 300 / 0|
|Total duration with drain|153 s|140 s|
|Offers / expired per SQL|323 / 23|300 / 0|
|READY to first offer p95|581.2 ms|576.2 ms|
|API log response p95 in 120 s|16 ms|18 ms|
|Simulator errors / capacity violations / counter mismatches|0 / 0 / 0|0 / 0 / 0|
|Mixed workflow p95 from simulator|76 ms|74 ms|

Second API window includes concurrent probes. Its two HTTP errors were intentional late acceptance and denied customer cancellation, both 409 for separate fixtures. First window had zero HTTP errors. Second simulator's expiry count 27 was database-wide, including earlier fixtures. SQL found zero for that cohort. Snapshot across loads and other probes had 603 assignments and 603 distinct order IDs, no over-capacity rows, zero failed queue entries and no worker failure log matches. Later check found no unreleased assignments. Database CHECK and unique indexes enforce committed invariants. No continuous transaction trace.

## Independent probes

- Ten parallel accepts of one offer all returned 200 with a single active assignment before batching. Compatible second order reached active two, reserved zero and route version two with four stops. Distant dropoff yielded no offer in one second. Both compatible orders ended DELIVERED and PAID.
- Nearest rider received the offer. After roughly 33 seconds original acceptance returned 409 and another rider had the same order. After over 60 seconds silence online=false, no location, no offers. Waiting READY fixtures retained in QA.
- Stopped only QA worker. Created READY via signed API flow and queued eight duplicate dispatch jobs. No offer while stopped. Restart produced one pending offer, reserved one. Restaurant cancellation returned 200 and reserved zero. No terminal failed jobs. No forced database outage or exhausted-retry recovery test.
- SSE connected twice, snapshots READY ETA 144 s. PICKED_UP then pings five seconds apart at latitudes 16.001 and 16.003 yielded 100 and 50 s. tracking_stale after about 63 s of silence. Final ping ETA zero then delivered, GET confirmed PAID and DELIVERED. Redis PUBSUB NUMSUB returned zero after close. Worker restart overlapped the stale interval.
- Support questions about location, delay and arrival all returned READY, 144 s, PICKUP_DELAY and fallback. No provider credentials. No evidence of live tool execution.
- Baseline closer rider won. Added nearby READY demand and pending reservation, then slightly farther rider won. Both cancellations released reservations. No isolated feature-off control.
- 68 location requests produced eight 429s and recovery 200 after 1.6 s. Separate repeat split across two API processes on ports 13000 and 13001 also produced eight 429s.
- No remote load, k6, browser automation, public Git history or hosted endpoint test performed. Additional inline scenarios and first simulator raw console output are summarized here, not packaged as a full replay suite.

