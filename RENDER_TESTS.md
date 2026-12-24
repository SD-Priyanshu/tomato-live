# Render preparation and local verification

## Decision

**Suitable for a bounded portfolio trial. The constrained configuration misses the competition throughput target.** The existing desktop results in TEST_RESULTS.md use a different resource budget. No Render service, external database, remote build, public domain, card check, Git push or hosted measurement was involved.

## Changes

| Files | Purpose |
|---|---|
| backend/Dockerfile.render, backend/render.mjs | Non-root image, migration gate, private migration URL, pool and heap limits, supervised API and worker |
| backend/src/config/env.ts, backend/src/config/fixture.ts, backend/src/app.ts, backend/src/server.ts | Mode validation, per-process fixture access, exact origin, proxy, redaction, HTTP logging and port binding |
| backend/src/worker.ts, backend/src/infra/outbox/relay.ts | Redis connection reuse, mapping rebuild on reconnect, idle polling, job retention and drain order |
| backend/src/modules/ops/router.ts, backend/src/modules/tracking/router.ts | Combined readiness and SSE capacity |
| backend/scripts/simulation.ts, backend/src/modules/control.ts, backend/src/modules/scenarios.ts, backend/src/modules/dispatch/service.ts | Private actor requests, portfolio sessions, workload caps, cleanup, single-server scenario and reuse of cohort filtering |
| frontend/src/Control.tsx | Existing Vite API helper, hosted sessions, matching limits, docs link, cold starts and idle polling |
| README.md, ARCHITECTURE.md, RENDER_DEPLOYMENT.md, RENDER_TESTS.md | Startup, architecture, service settings, mode switch, migration and evidence |

Compose files, original Dockerfiles, startup scripts, Prisma schema and migrations, problem statement, evaluator contracts, routing and assignment transactions remain intact.

## Test setup

Local Docker Desktop. The web service ran as one container capped at 0.1 CPU and 512 MiB with swap limited to the memory cap. PostgreSQL 17 had 0.1 CPU and 256 MiB. No 1 GB disk cap was imposed. Redis 7 had 25,000,000 bytes maxmemory, noeviction and 50 maxclients. Render Key Value may use a different compatible engine. The test client ran in a separate uncapped container. This setup does not reproduce public networking, TLS, provider sleep or hardware.

The two sequential loads used the existing compiled simulate.js with --all-moving, 100 riders per run, 20 customers, five restaurants, capacity two, 85 seconds requested injection, 30-second offer TTL and the standard 40-second drain. ORDERS selected 200 then 300. Different latitudes (32 and 34) separated cohorts in the same fresh competition database. The simulator awaits each creation/payment/status workflow in sequence and falls behind schedule under CPU pressure. Totals include drain but exclude initial actor setup. SQL intervals use persisted timestamps. READY-to-first-offer uses the earliest offer minus the STATUS_READY event, nearest-rank percentiles. API errors below are simulator-reported workflow/stream errors, not an independent proxy access log.

The load container used the initial hosted build. Subsequent changes added stricter startup validation, redaction, private portfolio fixture checks, demo cleanup, idle pacing and a tracking-scenario wait. The competition load path retained the same transaction logic, pools, concurrency and CPU limits. A separate smoke test checked the release image. During part of the run, local scenario tests used distinct databases on the same Postgres instance and separate app/Redis containers. This can add database contention. Connection figures below distinguish the competition database from those other clients.

## Measured results

| Local metric | 200 orders | 300 orders |
|---|---:|---:|
| Simulator elapsed including drain | 779 s | 1,015 s |
| Creation and READY injection | 739.075 s | 974.877 s |
| SQL first creation to last delivery | 738.698 s | 976.799 s |
| Created / delivered in first 120 s from first creation | 25 / 22 | 35 / 31 |
| Dispatch p50 / p95 / p99 in ms | 1,600 / 3,298 / 3,703 | 1,399 / 2,697 / 3,000 |
| Acceptance p95 in ms | 3,700 | 3,295 |
| Created / paid / READY | 200 / 200 / 200 | 300 / 300 / 300 |
| Offered / assigned / delivered | 200 / 200 / 200 | 300 / 300 / 300 |
| Duplicate assignments / capacity violations / counter mismatches | 0 / 0 / 0 | 0 / 0 / 0 |
| Failed dispatch / expiry jobs retained | 0 / 0 | 0 / 0 |
| Workflow errors / expired offers / pending | 0 / 0 / 0 | 0 / 0 / 0 |
| Sampled SSE deliveries | 1 of 1 | 1 of 1 |
| Web container memory high-water at end | 131.4 MiB | 143.1 MiB |
| Key Value memory high-water observed through run | 2,560,688 B | 2,856,400 B |
| Maximum sampled Redis clients including observer | 8 | 8 |
| Maximum sampled Postgres clients across all test databases | 23 | 22 |
| Competition database during active sampling | 8 app + 1 observer | 8 app + 1 observer |

Both clients exited 0. SQL confirmed 500 deliveries and at most one assignment per order. Capacity and counters use post-run invariants, with race coverage from separate tests. Failed job counts use the BullMQ failed sets at the end of each run. The SSE figures are samples, not a 100-stream load test.

Resource measurement used Docker cgroup v1 memory.max_usage_in_bytes after the initial v2 path was unavailable. Memory includes processes and charged cache. The Redis and container high-water marks are cumulative across both runs, with a new peak in the second run. Postgres reached 249,155,584 bytes (237.6 MiB) across the tests. Connection maxima use 132 and 175 samples respectively. Counts can miss short bursts including the simulator's final read-only invariant queries. Redis reported zero evictions and zero rejected connections.

**CPU was the dominant observed constraint.** The web cgroup was throttled in 7,946 of 8,037 scheduling periods through the first run and 10,035 of 10,125 between first and last samples of the second. Postgres recorded 1,952 throttled periods out of 17,399 across the test. Throttled-period counts are not CPU percentages. The API and worker shared one tenth of a CPU while 100 riders sent location and offer requests. The sequential injector waited on these same resources. The benchmark measures that combination, not an independent upper bound on dispatch throughput under a different client. No provider-side performance is inferred.

## Functional checks

- The release Dockerfile built successfully. Prisma applied the initial migration to an empty database and repeated startup with no pending migrations. A separate release smoke run used DIRECT_URL and DATABASE_URL pointing to the same local instance, served Swagger (200), blocked demo access in competition (403), and delivered four out of four signed orders. Cross-provider TLS and a real pooler remain untested.
- Backend lint passed. All 25 offline unit tests passed with loopback enabled. The first sandbox run blocked test sockets. The existing isolated PostgreSQL/Redis integration suite passed 16 tests. The explicitly optional live inference test stayed skipped. These tests cover request parsing, actor response shape, JWT/role ownership, legal state changes, duplicate creation, payment amounts and signatures, replay, capacity, concurrency, expiry, dispatch, SSE ownership and ETA. They use the test configuration, separate from the constrained deployment.
- The static TypeScript/Vite build passed. The frontend package has no lint script. Headless Edge used the built assets and local API with two simulated HTTPS origins intercepted locally. The release run showed map movement paths, 12 deliveries, five stream events, 1,992 ms dispatch p95, the scenarios tab and a delivered-order fallback answer. No Render traffic was involved. The dashboard uses server-side authenticated SSE and polls bounded snapshots. Proxy streaming still needs an on-host check.
- The release portfolio run delivered six of six orders and observed seven stream events. All 21 scenario cards passed, including simultaneous accepts, nearest rider, availability and offline recovery, 30-second expiry and reassignment, payment replay/forgery, idempotency, reconnect with changed ETA, batching, surge, limits and support. The hosted limit card observed 10 throttled requests on one API. Cross-replica behavior stays a local Compose test. A separate repeat initially timed out when a one-off movement preceded the asynchronous assignment metadata. The scenario now waits for routing metadata with a deadline. The targeted repeat and full release suite passed.
- Bad origin returned 403, missing session 401, oversize demo 400, another session's read and stop 404, overlap 409, and public portfolio fixture creation 404. Browser credentials contain a low-privilege per-session identifier. Treat it as private. Do not put real customer information in the demo.
- Loss of the isolated Redis process caused readiness 503, lost the sentinel and invalidated the old session. Readiness recovered. In a separate release test Redis lost its data with one pending offer. A fresh ping from another rider resulted in reassignment and the original reservation returned to zero. After acceptance and an application restart the active tracking mapping was present and the new rider completed delivery. This checks a specific recovery path. Lost history, rate limits and sessions cannot be reconstructed.
- Forced worker death stopped the API and exited the supervisor with code 1. Forced API death stopped the worker with exit 1. Restarting the container restored readiness. Graceful Docker stop exited normally. A process failure can interrupt a demo, and real Render restart timing remains unmeasured.

## Release risks and next steps

1. Use [the deployment guide](RENDER_DEPLOYMENT.md) to check workspace limits, exact dashboard settings, eligibility, competition secrets and the database cutover. No shared service has been modified. A card prompt, unavailable free slot or shared usage risk is a stop condition under the zero-budget constraint.
2. The 300-order run did not meet the two-minute goal. Do not use earlier unrestricted desktop figures as hosted evidence. At zero cost, profile the repeated authenticated location and offer requests, query counts, serialization and outbox writes on the local capped image. Compare a bounded-concurrency test driver with the original serial workflow and repeat races after any tuning. Keep original benchmark figures separate. Do not relax role checks, lengthen freshness or remove asynchronous dispatch. If competition rules permit, provide a reproducible local Docker run alongside honest hosted measurements.
3. Verify actual cold start, HTTPS CORS, authenticated SSE through Render, platform health timeouts and real storage usage before submitting. Reserve the competition API for evaluation. Restore interactive access by switching to portfolio mode when judging is over. The two modes deliberately exclude concurrent public simulation and evaluator traffic.
4. A free instance can sleep, restart or be suspended. CPU pressure can make probes fail. Only synthetic data is appropriate. Move PostgreSQL before expiry, keep private backups and monitor database growth, Key Value memory, shared hours, bandwidth and external compute. The same static URL can remain in place. No permanent free availability is guaranteed.
