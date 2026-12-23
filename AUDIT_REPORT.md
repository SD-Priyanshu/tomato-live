# Tomato Live regression audit | 22 December 2026

**Estimated 96/100 mandatory and 25-30/30 potential bonus.** Local engineering estimate only. No official individual bonus weights. The original PROBLEM_STATEMENT.md governs. See TEST_RESULTS.md for measurements and API_CONTRACT_AUDIT.md for HTTP behavior.

|Area|Result|Implementation and executed evidence|Estimate|
|---|---|---|---|
|M1 auth, design|VERIFIED locally|backend/src/app.ts, middleware/errors.ts, modules/auth/router.ts. Exact actor fields, direct Swagger 200, malformed 400 and oversized 413. Four browser roles and cross-account refusals.|10/10|
|M2 state and idempotency|VERIFIED|modules/orders/router.ts. Duplicate creation, conflicting keys, illegal transitions and repeated READY with one event. Pickup and cancellation raced with one success and one 409.|15/15|
|M3 locations|VERIFIED|modules/riders/router.ts, worker.ts and Redis GEO. Five-second browser pings. Simulated 60-second stale boundary and 205 nearer invalid GEO members. Earlier real silence produced tracking_stale.|10/10|
|M4 async dispatch|VERIFIED for measured scenarios|modules/dispatch/service.ts dispatchOrder, expireOffer, acceptOffer and infra/outbox/relay.ts. Parallel job and acceptance tests, late offer refusal, SIGKILL recovery and 300 unique deliveries. Order/rider/offer locking and SQL uniqueness and capacity constraints retained.|20/20|
|M5 tracking|VERIFIED locally|modules/tracking/router.ts, dispatch/routing.ts and frontend/src/tracking.ts. Real authenticated snapshots, movement, ETA, status and delivery events. Remaining-stop ETA tested. Earlier reconnect and cleanup probes. Long-duration reconnection under infrastructure outage remains untested.|14/15|
|M6 payments|VERIFIED|modules/payments/router.ts. Raw HMAC, timestamp window, changed body, duplicate ID, wrong amount and unpaid acceptance. Production workload used signed events.|10/10|
|M7 support|PARTIAL|modules/support/router.ts. Mocked tool execution, authorized facts, verified provider text, rejection of fabricated text and foreign arguments, fallback and delay grace passed. Live provider UNVERIFIED.|8/10|
|Engineering|PARTIAL|Clean backend build, frontend build, lint, typecheck, real services, CI steps and production profile. Hosted HTTPS and remote repository eligibility UNVERIFIED.|9/10|
|G1|VERIFIED|backend/tests/integration/workflow.test.ts and backend/scripts/qa-recovery.mjs cover duplicate jobs, competing actions, reservations and restart. No separate weight.|Included|
|G2|VERIFIED|backend/scripts/simulate.ts ran both requested cohorts and a production-mode repeat with actual API calls. Default offline and ignored-offer behavior retained.|Included|
|Batching|VERIFIED locally|addCompatibleStops and remainingEta. Two active orders with ordered stops, no third offer, incompatible detour unit test, two deliveries via Edge. No road-network routing.|Shared bonus|
|Surge|VERIFIED locally|dispatchOrder and scarcityPenalty. Equivalent geography selected different riders with flag off/on. Fresh free slots, distance penalty, zero-supply retry and age cap. Admin displayed observed decision. Snapshot scoring is not a rolling demand forecast.|Shared bonus|
|Rate limiting|VERIFIED locally|middleware/rate-limit.ts Redis token bucket. Two API processes shared one budget, 12 of 72 requests received 429 with Retry-After and a later ping succeeded.|Shared bonus|

Module paths above are relative to src unless otherwise noted. Tests sample interleavings, not a proof for every failure. The hard-kill test covers work queued during downtime. It does not kill a job precisely between its database commit and queue acknowledgement. Public traffic, third-party LLM quality and sustained city-scale demand were outside the measured runs.

## Release verdict

Ready for a local automated rehearsal. Before public submission, verify a real tool call, public ingress and Git eligibility. One local commit was present. The previous 86/100 audit predates these changes. No commit, push or history modification was performed.
