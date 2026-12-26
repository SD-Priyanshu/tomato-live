# Tomato Live AWS verification

## 26 December 2026 | Current deployment

The deployment owner reported the following results for [c9f0b8c](https://github.com/SD-Priyanshu/tomato-live/commit/c9f0b8c). During the documentation review, anonymous checks independently confirmed the public GitHub revision, successful CI conclusion and HTTP 200 responses from the [site](https://tomato-live.duckdns.org/), [Swagger UI](https://tomato-live.duckdns.org/docs/), [OpenAPI document](https://tomato-live.duckdns.org/openapi.json), [liveness](https://tomato-live.duckdns.org/health/live) and [readiness](https://tomato-live.duckdns.org/health/ready). The review did not rerun production workflows.

| Check | Result |
|---|---|
| [GitHub Actions CI #11](https://github.com/SD-Priyanshu/tomato-live/actions/runs/51914252237) | Passed in 56 s. 41 backend unit, 20 integration and 2 frontend tests passed. One external LLM test intentionally skipped |
| AWS deployment | Four updated backend images built successfully. All nine containers healthy at verification |
| Public API | HTTPS liveness and readiness passed. [Production verifier](backend/scripts/verify-production.mjs) passed 19/19 checks |
| Swagger review | Order creation, evaluator actors, signed payment webhook, SSE tracking and support reviewed |
| Browser access | Frontend verified in normal and incognito windows |
| Live simulation | 12/12 deliveries with 6 riders in 27.2 s. Dispatch p95 was 1,005 ms. Zero duplicate assignments and zero capacity violations observed |
| Batching | Compatible route passed. Incompatible destination and third order rejected |
| Remaining-stop ETA | 164 s and 189 s, both matching independently calculated route sums |
| Surge | Surge-aware assignment passed |
| Rate limiting | 72 requests, 12 throttled, API recovered. The hosted scenario exercised one API instance |
| Support | Grounded deterministic tool-backed fallback passed. External LLM inference remains disabled and unverified |

An intermittent repeated-click UI concern could not be reproduced reliably. Its cause remains unknown. The live simulation covers a small workload. The 200- and 300-order AWS measurements below apply only to the earlier revision. No official score or bonus award is implied.

## 25 December 2026 | Historical deployment

**All 510 internal benchmark orders were assigned and delivered.** A separate public HTTPS check delivered one more order, bringing the day's total to **511 synthetic deliveries**. Both large workloads finished delivery within 120 seconds.

The tested revision was `e9b7c75` on one AWS EC2 `m7i-flex.large` in Mumbai with 2 vCPUs, 8 GiB RAM, Ubuntu 24.04 and 40 GiB of gp3 storage. The evaluator and public demo ran in isolated stacks on that host. See the [public site](https://tomato-live.duckdns.org), [Swagger UI](https://tomato-live.duckdns.org/docs/) and [deployment runbook](AWS_DEPLOYMENT.md).

### Internal evaluator benchmarks

The simulator shared the EC2 host with the application and called the evaluator API over loopback from the API container. These timings exclude the public HTTPS path.

| Metric | Small test | Benchmark 1 | Benchmark 2 |
| --- | ---: | ---: | ---: |
| Orders | 10 | 200 | 300 |
| Moving riders | 5 | 100 | 100 |
| Original cohort (`SIM_LAT`) | 30 | 32 | 34 |
| Injection duration (s) | 15 | 85 | 85 |
| Delivered | 10 | 200 | 300 |
| Actual completion (s) | 15.879 | 89.213 | 90.043 |
| Script runtime (s) | 54 | 125 | 125 |
| Dispatch p95 (ms) | 239 | 257 | 262 |
| Acceptance p95 (ms) | 27 | 39 | 62 |
| Workflow p50 (ms) | 37 | 31 | 32 |
| Workflow p95 (ms) | 130 | 55 | 56 |
| Workflow p99 (ms) | 130 | 84 | 138 |
| Duplicate assignments | 0 | 0 | 0 |
| Capacity violations | 0 | 0 | 0 |
| Counter mismatches | 0 | 0 | 0 |
| Expired offers | 0 | 0 | 0 |
| Pending orders | 0 | 0 | 0 |
| Workflow errors | 0 | 0 | 0 |

**Actual completion** measures the interval from the first persisted order creation to the last persisted delivery event in each cohort. PostgreSQL independently confirmed all 510 assignments and deliveries. The 120-second comparison uses that interval.

**Script runtime** includes a fixed completion window after the last injection. The [CLI simulator](backend/scripts/simulation.ts) waits the offer lifetime plus 10 seconds, even if every delivery has finished. With an 85-second injection schedule and a 40-second window, both large runs reported 125 seconds.

Dispatch measures READY to first offer. Acceptance measures the offer acceptance request. Workflow measures order creation through payment and restaurant readiness. Each run captured one successful SSE delivery sample. Redis reported zero failed jobs in both the dispatch and offer expiry queues.

### Public HTTPS verification

All five smoke endpoints returned HTTP 200 on both internal and public HTTPS checks. From outside AWS, [verify-production.mjs](backend/scripts/verify-production.mjs) passed **19 individual checks** over public HTTPS. This separate single-order run covered evaluator actors and JWT authentication, idempotent creation, signed competition payment and replay protection, restaurant transitions, rider location, dispatch, acceptance, pickup, delivery, live SSE updates and authorized retrieval.

AI support returned a grounded fallback matching the delivered order. **Live external LLM inference remains unverified.** These observations establish neither an official competition score nor exhaustive production recovery coverage.

### Host and container observations

After approximately 18 hours of uptime, all nine running containers were healthy. Each reported zero restarts and no out-of-memory termination.

| Host measurement | Observation |
| --- | ---: |
| RAM used before testing | 1.1 GiB |
| RAM used after testing | 1.2 GiB |
| RAM available after testing | 6.4 GiB |
| Available storage | 33 GB |
| Storage utilization | 15% |

These are before/after snapshots. Peak resource usage during the runs was not measured.

## Reproduce the historical workload configuration

### Original small-test command

The 25 December small test used this command from the repository root.

```bash
sudo sh deploy/aws/compose.sh exec -T -e BASE_URL=http://127.0.0.1:3000 -e ORDERS=10 -e RIDERS=5 -e SIM_LAT=30 -e DURATION_SECONDS=15 api node dist/scripts/simulate.js --all-moving
```

### Fresh reproduction cohorts

The examples below use latitudes 36, 38 and 40 to keep new records separate from the original cohorts 30, 32 and 34. Run these Bash commands sequentially on an idle, authorized AWS installation. They create persistent synthetic records. If any example latitude band is already in use, choose an unused one and update the SQL filter to match.

```bash
cd /opt/tomato
tomato() { sudo sh /opt/tomato/deploy/aws/compose.sh "$@"; }

tomato exec -T -e BASE_URL=http://127.0.0.1:3000 -e ORDERS=10 -e RIDERS=5 \
  -e SIM_LAT=36 -e DURATION_SECONDS=15 api node dist/scripts/simulate.js --all-moving
tomato exec -T -e BASE_URL=http://127.0.0.1:3000 -e ORDERS=200 -e RIDERS=100 \
  -e SIM_LAT=38 -e DURATION_SECONDS=85 api node dist/scripts/simulate.js --all-moving
tomato exec -T -e BASE_URL=http://127.0.0.1:3000 -e ORDERS=300 -e RIDERS=100 \
  -e SIM_LAT=40 -e DURATION_SECONDS=85 api node dist/scripts/simulate.js --all-moving

tomato exec -T redis redis-cli zcard bull:tomato-dispatch:failed
tomato exec -T redis redis-cli zcard bull:tomato-offer-expiry:failed
```

### PostgreSQL timing query

Run in the same shell. Confirm that orders, assignments and deliveries each match the expected cohort size before interpreting the elapsed time. A partial cohort can produce a misleadingly short interval.

```bash
tomato exec -T postgres psql -v ON_ERROR_STOP=1 -U tomato -d tomato_live <<'SQL'
SELECT round(r.lat) AS cohort,
       count(DISTINCT o.id) AS orders,
       count(DISTINCT a.order_id) AS assigned,
       count(DISTINCT e.order_id) AS delivered,
       round(extract(epoch FROM max(e.created_at) - min(o.created_at))::numeric, 3)
         AS completion_seconds
FROM orders o
JOIN restaurants r ON r.id = o.restaurant_id
LEFT JOIN assignments a ON a.order_id = o.id
LEFT JOIN order_events e ON e.order_id = o.id AND e.event_type = 'STATUS_DELIVERED'
WHERE round(r.lat) IN (36, 38, 40)
GROUP BY 1 ORDER BY 1;
SQL
```

## Reproduce the public HTTPS check with authorization

From the repository root on an external machine with Node.js 22 or later, run this PowerShell command only when authorized to create one additional persistent synthetic order and its actors.

```powershell
node .\backend\scripts\verify-production.mjs
```

The script targets the public site directly, requires no database or Redis access and uses the documented competition webhook fixture. It prints PASS or FAIL per stage and exits with code 1 on failure.
