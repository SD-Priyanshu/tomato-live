## AI Support verification | 23 December 2026

- All 25 backend unit tests passed. These include the original 18 support regressions, two new tests for offline operation and grounded details, and five routing tests. All provider responses were mocked.
- Both npm production builds passed. The isolated audit/control Compose project built and started the API, replica, worker, web, PostgreSQL and Redis. Migration completed and the backend services and databases passed health checks.
- The compiled API matched all three root LLM settings by value without printing them. The standard Compose worker had zero LLM entries. Local worker loading and the running audit worker also excluded provider settings. The isolated API ran without a key and with external inference disabled.
- Headless Edge completed eight simulated orders through the web UI with real HTTP, PostgreSQL, Redis and BullMQ. Dispatch p95 was 214 ms with seven stream events and zero duplicate assignments or capacity violations. SQL confirmed eight paid, delivered orders and independently confirmed the selected order.
- The selected order returned HTTP 200, fallback mode, paid status, delivered status, zero ETA, NO_DELAY and unavailable rider location. The browser displayed the API reply. Origin, session and cross-run checks passed.
- A mocked fetch check verified 32-second timeouts on both support paths and no added deadline on overview polling. The browser run exercised normal responses. No live provider, full integration suite or full scenario sweep was run in this pass.

## Dispatch Control Center regression | 22 December 2026

These measurements use the dedicated loopback tomatocontrol stack with one controller, a second rate-limit API, real Redis/BullMQ and PostgreSQL. All runs used real HTTP calls and synthetic data. The earlier 96.354-second production-mode result below used a different workload schedule. These numbers are independent observations.

| Dashboard measurement | 200 orders | 300 orders |
|---|---:|---:|
| Riders reporting online | 100 | 100 |
| Created / paid / READY | 200 each | 300 each |
| Assigned / picked up / delivered | 200 each | 300 each |
| Offers generated and accepted | 200 | 300 |
| Expired / pending / workflow errors | 0 / 0 / 0 | 0 / 0 / 0 |
| Injection, including actor setup | 49.959 s | 74.926 s |
| First creation to last delivery | 51.344 s | 76.906 s |
| Drain after injection | 2.603 s | 2.401 s |
| End-to-end controller duration before cleanup | 52.562 s | 77.327 s |
| READY to first offer p50 / p95 / p99 | 108 / 221 / 265 ms | 150 / 193 / 251 ms |
| Recorded workflow HTTP p50 / p95 / p99 | 21 / 298 / 543 ms | 17 / 259 / 350 ms |
| Recorded HTTP calls | 3,809 | 5,613 |
| Delivered orders per second | 3.90 | 3.90 |
| Duplicate assignments / capacity violations / mismatches / failed jobs | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |

Both presets used four orders per second. SQL grouped the otherwise isolated latitude bands by time gaps between repeated runs. The four cohorts had 200, 300, 200 and 300 distinct assignments with matching delivery events and release timestamps. The initial dashboard runs measured 51.408 and 76.877 seconds. The repeat results above matched PostgreSQL. Both BullMQ failed sets were empty when queried. API timing measures the simulator's requests and excludes the persistent SSE connection and dashboard polling.

The original command `npm run simulate -- --evaluation --all-moving` ran with SIM_LAT=33 and DURATION_SECONDS=85 after extraction. It reported 300 deliveries, one SSE delivery sample, no errors, 261 ms first-offer p95 and 125 seconds including its fixed drain. SQL measured 89.208 seconds between first creation and last delivery. The CLI run preceded the optional route-recording callback used only by the control center.

### Controls, browser and scenarios

- An anonymous start returned 401, customer start 403, invalid rider count 400, unknown scenario 400, overlapping run 409 and cross-run support 404. Stopping an active run returned STOPPED. A custom four-rider, two-restaurant, three-customer run delivered all six orders.
- Headless Edge exercised the public summary, admin login, editable form, map, order and rider details, dispatch monitor, performance, report download, fallback support, a measured nearest-rider scenario, stop, mobile layout and Manual Demo. Five riders, three restaurants and two customers generated eight orders. All eight were delivered. Ten map layers were observed in the first browser check. The 390 px viewport had no horizontal document overflow. External basemap tiles were blocked.
- The first late-acceptance demonstration detected that the API could expire an offer without the worker's TIMED_OUT evidence. The fix writes that record inside the existing expiry transaction. The targeted rerun confirmed 409, zero original reservations and an alternate offer. The real threshold and offer tests use the configured 60 and 30 seconds.
- Five unit tests passed. Fifteen database/Redis integration tests passed and the opt-in live model test skipped. Type checking, ESLint, Vite production build, Docker builds, API readiness, Swagger and OpenAPI checks passed. The resolved evaluator profile published only web and did not enable control endpoints. Vitest reported its existing native-loader warning.

The final full Scenario Lab sequence passed all 21 cases. See [FRONTEND_STATUS.md](FRONTEND_STATUS.md) for individual outcomes. One remaining-stop ETA was 189 seconds against an independent 189-second calculation. The two-process limiter produced 12 throttled responses and recovered. The final Edge export contained eight paid and delivered orders, eight released assignments, recorded drop stops for all eight, five fresh rider records, two distinct customers, three restaurants and seven sampled SSE events. The export test found no actor JWT or signing value. The separate stop and nearest-dispatch actions also passed.

## Earlier backend release evidence


## Actual all-moving runs

Each row used 100 real HTTP rider loops. Seed 20261221. Two source runs used npm run simulate -- --all-moving with DURATION_SECONDS=60 and SIM_LAT=21, and npm run simulate -- --evaluation --all-moving with DURATION_SECONDS=75 and SIM_LAT=13. The production repeat used the compiled simulator from the rebuilt image against http://web through Nginx, DURATION_SECONDS=92 and SIM_LAT=17. Separate QA and production-mode projects and volumes were used. No third-party traffic was generated by the simulator.

|Metric|QA 200|QA 300|Evaluator 300|
|---|---:|---:|---:|
|Created, paid, READY, assigned and delivered|200 each|300 each|300 each|
|Creation through last READY (s)|59.774|74.831|91.725|
|Total simulator time including drain (s)|106|121|138|
|Offers generated|200|300|300|
|Expired / pending / workflow errors|0 / 0 / 0|0 / 0 / 0|0 / 0 / 0|
|Dispatch p95 (ms)|263|207|438|
|Creation-to-READY p95 (ms)|88|82|251|
|Acceptance p95 (ms)|37|45|169|
|Duplicate assignments / over capacity / counter mismatch|0 / 0 / 0|0 / 0 / 0|0 / 0 / 0|

Production SQL joined orders, assignments and STATUS_DELIVERED events. Count 300, distinct assigned order IDs 300, delivered 300. Last delivery minus first order creation was 96.354 seconds. The command remained active for its drain interval. PostgreSQL had 300 accepted offers and no rider over capacity. Both BullMQ failed sets had cardinality zero. A log sample during drain covered 6,346 API responses, zero HTTP errors and p95 45 ms. One sampled SSE stream observed delivery. The simulator checks order and rider cohorts by ID. Earlier QA runs preceded the final count cross-check and all-moving shortfall exit guard. The evaluator repeat included both.

## Tests

- npm test passed 5/5. npm run test:integration passed 15 with one intentional skip in qa_suite and Redis DB 14. The skipped real-provider test requires explicit LIVE_LLM_KEY and LIVE_LLM_MODEL. No external LLM call was made.
- npm run lint, npm run typecheck and npm run build --prefix frontend passed. The in-place Windows build hit EPERM replacing Prisma's loaded DLL. A fresh temporary source copy with npm ci and npm run build passed. Docker builds also passed. Vitest emitted a future native-loader warning. Hosted CI was not executed.
- Contract probes checked exact default actor keys, direct Swagger, JSON syntax 400 and oversized general and webhook JSON 413. Signed and replay checks, capacity, deadline, cross-user access, role dashboards, idempotency races and SSE lifecycle passed.
- New PostgreSQL/Redis test sent parallel READY calls, four dispatch calls per order and five acceptance requests per offer. Two compatible orders yielded ordered pickups and drops. The third had no pending offer. Pickup versus cancellation produced one 200 and one 409. Newly assigned order had NO_DELAY.
- Surge test used identical pending orders and geography with the flag off then on. Selection switched from the closest rider to the less scarce alternative. Stale scores aged 60 seconds produced no offer. 205 nearer synthetic GEO members without eligible DB records did not hide valid riders. Mocked DB and Redis readiness errors returned 503.
- backend/scripts/qa-recovery.mjs passed against two real API processes. 72 alternating pings produced 12 HTTP 429 responses with Retry-After. Recovery succeeded after 1.2 seconds. The QA worker received SIGKILL before READY. No offer appeared while stopped, one appeared after restart, reserved count rose to one and cancellation restored zero.
- Mocked model test received actual authorized order ID in the tool result, selected a verified reply and rejected invented text, unauthorized tool arguments and provider failure. A different customer received 403 before provider access. Live quality remains unmeasured.
- Edge automation used separate contexts for the four seeded roles. Initial clicks included a missed map pin and a distant route that waited until capacity was released. Repeated with two nearby drops. Both orders passed checkout, mock payment, kitchen acceptance and READY, movement, offer acceptance, pickup and delivery. After the SSE list fix, both cards and tracking showed READY, ETA eight minutes. Support showed verified fallback. Admin showed demand 1, free slots 1, distance 1.23 km and penalty 0.00 km. Third-party map tiles were blocked for this local test. The browser harness was temporary.
- Production Compose config published only web. Smoke tests returned 200 for /health/live, /health/ready, /docs, /docs/ and /openapi.json. Live internet deployment and GitHub visibility remain unverified.
- One local Git revision was present. A targeted history pattern check identified the example environment placeholder only. This is not a guarantee of secret absence. No real credentials were added. Git history and existing volumes were preserved.

## Earlier audit context

The original simulator run deliberately included eight offline actors. It delivered 294 by 120 seconds and 300 after drain with 23 expired offers. A separate stale-stream probe observed tracking_stale after about 63 seconds and zero subscribers after disconnect. These are historical measurements. Current regression runs above use all-moving mode.

## Simplified simulation dashboard | 2026-12-22

Edge used the isolated Nginx site on 127.0.0.1:15173, actual API, PostgreSQL, Redis and worker. External tile requests were blocked. The browser verified plotted markers, order activity, collapsed technical output, Swagger HTTP 200, the selected order answer, a separate stopped run and 390px layout.

- Full browser pass with 5 riders, 3 restaurants, 2 customers, capacity 2, 8 orders and a 12-second window delivered 8/8. Dispatch p95 was 244 ms, with seven sampled stream events and zero duplicate assignments or capacity violations. All 21 scenario buttons returned Passed in sequence, including real expiry and offline waits.
- After wording, report retention, component isolation and polling changes, the final image quick pass repeated the same workload. Eight payments, assignments, pickups, deliveries and releases were verified. Dispatch p95 was 270 ms, with seven stream events and zero duplicate assignments or capacity violations. Concurrent assignment and payment replay passed again. Support returned deterministic fallback. Live LLM access was not tested.
- Final Edge checks rejected missing session and unauthenticated admin starts (401), foreign origin (403), unlisted scenario and 301 orders (400), another session's read/stop/ask and unrelated order (404). The cookie was HttpOnly, Strict and path-scoped. No actor JWT or known demo credential was detected in the checked traffic. The browser bundle check excluded known demo credentials and signing key variable names.
- Backend regression passed 5 unit and 15 integration tests with one optional provider skip. Type checking, lint, Vite production build and Docker builds passed. The 200/300 workload measurements above belong to the earlier shared-runner audit.

## Folder restructuring verification | 2026-12-22

The root Compose build and startup completed with existing named volumes. Migration exited 0. API, worker, Redis and PostgreSQL were healthy. Nginx returned HTTP 200. All five smoke paths passed on development and the isolated evaluation profile. Local API, worker probe and Vite also returned HTTP 200 after restarting from the new directories.

- Backend build, lint, type checking and Prisma validation passed. Frontend type checking and production build passed. CI paths were updated locally. No remote CI run was triggered.
- Unit 5/5, integration 15 passed and one optional live-provider skip, focused race 1/1. The isolated worker crash and distributed limit recovery checks passed.
- Edge passed 21/21 scenarios and delivered 8/8 orders. The independent control API suite passed 21/21 plus its 6-order run. AI used fallback.
- The CLI delivered 24/24 with 12 riders. With 100 riders the shared simulator delivered 200/200 in 51.691 seconds and 300/300 in 76.951 seconds from first order to last delivery. Dispatch p95 was 184 ms and 249 ms respectively. Both had zero errors, duplicate assignments, capacity violations, counter mismatches and failed jobs.
- Separate k6 fixed-window run passed 2,401/2,401 checks and reported zero failed HTTP requests out of 7,024. Its delivery counter reported 341 for 300 orders. SQL on the isolated cohort showed 295 distinct delivered orders, 295 released assignments and five READY orders at shutdown. The existing counter measures successful calls and does not deduplicate order IDs. The load script was moved unchanged.
