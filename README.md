# Tomato Live - Delivery simulation

Tomato Live is a TypeScript/Express modular-monolith backend for order creation, mock payment confirmation, restaurant state changes, concurrent rider dispatch, live rider location, SSE tracking, and grounded customer support. PostgreSQL is authoritative for orders and assignments; Redis provides rider GEO/freshness state, rate limiting, Pub/Sub, and BullMQ.

[Live simulation](https://tomato-live.duckdns.org/) · [Swagger UI](https://tomato-live.duckdns.org/docs/) · [OpenAPI JSON](https://tomato-live.duckdns.org/openapi.json) · [Production verification](AWS_TEST_RESULTS.md)

## Repository layout

Run the commands below from the repository root. Keep .env beside compose.yaml. The backend and Prisma CLI load it without overriding exported variables. Docker receives runtime configuration through Compose. The two image build contexts exclude the root environment files.

- **backend/** contains the API, worker, Prisma schema and migrations, tests, simulator and operational scripts. Use this as the service root for Procfile deployments.
- **frontend/** contains the React app, Vite configuration and Nginx image. The Compose service name remains web.
- **Root** contains documentation, Compose configurations, environment files and GitHub Actions.

## Start locally on Windows

Start Docker Desktop and open PowerShell in the project root. If PowerShell blocks local scripts, run `Set-ExecutionPolicy -Scope Process RemoteSigned` once in that terminal. This setting expires when you close it.

```powershell
.\start.ps1
```

Open **http://127.0.0.1:15173/** and select **Start Simulation**. No login, host npm install, manual seed or separate backend command is required. The first start builds missing images. After changing source code or Dockerfiles, use `.\start.ps1 -Build` to refresh images.

- `.\status.ps1` shows containers, health and links. A migration container that exited with code 0 is normal.
- `.\stop.ps1` stops only the simulation and keeps its containers and data volumes.
- [Swagger](http://127.0.0.1:13000/docs/), [liveness](http://127.0.0.1:13000/health/live) and [readiness](http://127.0.0.1:13000/health/ready) use the simulation API.

These commands reuse the **tomatocontrol** project and its local signing secrets. On first use they generate random secrets without writing them to disk outside Docker or changing your shell settings. Keep ports 15173, 13000, 15432 and 16379 free for this project. Keep the demo local and never forward its ports publicly.

The standard application (`docker compose up -d --build --wait` with a configured .env), audit and evaluator workflows remain separate. The standard application does not enable interactive controls.

## Delivery simulation

Open **http://127.0.0.1:15173** on the isolated stack. In **Simulation**, set riders and orders, then click **Start Simulation**. No login is needed. **Test Scenarios** runs individual backend checks. **AI Support** answers questions about orders from the latest simulation. The header links to Swagger.

### Optional manual setup for seeded control tests

Use a disposable project. This stack binds the web and API services to loopback ports 15173 and 13000 and its own PostgreSQL and Redis to 15432 and 16379. Do not run another project on those ports. The API replica is internal. Use one management API per project. Keep these shell variables in a dedicated PowerShell session.

```powershell
npm --prefix backend ci
$env:COMPOSE_PROJECT_NAME = "tomatocontrol"
$env:COMPOSE_FILE = "compose.audit.yaml;compose.control.yaml"
$env:AUDIT_JWT_SECRET = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
$env:PAYMENT_WEBHOOK_SECRET = [guid]::NewGuid().ToString("N")
$env:DATABASE_URL = "postgresql://tomato:tomato@127.0.0.1:15432/tomato_live"
$env:REDIS_URL = "redis://127.0.0.1:16379"
$env:NODE_ENV = "development"
docker compose up -d --build --wait
npm --prefix backend run db:seed
```

The API signs simulated payments internally. A random local test secret works when the simulator and receiving API share it. For official evaluation use the separate evaluator instructions below. The sandbox contains known demo logins and open actor creation. Never forward its ports publicly. Do not point it at a production database or an evaluator queue. Use `docker compose stop` from the same shell to stop the sandbox while retaining its volumes.

The control API uses the same root LLM settings as the standard API. The older CONTROL_LLM_KEY and CONTROL_LLM_MODEL overrides have been removed. External inference defaults to disabled. The support card labels responses from order records as deterministic fallback.

### Running and reading a simulation

- In the public dashboard, choose 1–10 riders, 1–20 orders, 1–4 restaurants, 1–10 customers, capacity 1–2 and a duration of 1–90 seconds. Use whole numbers and allow at least one second per two orders. Deliveries can finish afterwards. The separate evaluator benchmarks still support 100 riders and 300 orders.
- Watch the map and order activity. Select a destination or order to see its events and ETA. Assigned is cumulative. Waiting counts unfinished orders without an assignment. Dispatch latency measures the 95th percentile from restaurant readiness to first offer.
- The 21 tests include offline riders and ignored offers. Their timeouts are real. Only one workload runs at once. Technical Details contains request paths and results.
- Stop prevents further injection, permits in-flight operations to settle and retires only that run's actors. The report freezes before cleanup. Unfinished pre-pickup orders are cancelled via restaurant APIs. Already picked-up orders are completed via rider APIs. An incomplete or stopped run can therefore show pending orders in its saved report.
- The demo keeps 24 reports in memory across sessions. Restarting the API clears reports. AI Support reads current order facts, which can change during cleanup.
- Run `node backend/scripts/verify-control.mjs` for protected API checks, a custom workload and the full scenario suite. Run `node backend/scripts/verify-control.mjs load` separately for 200 and 300 orders. Both assume this dedicated seeded stack. The stale and timeout cases wait for real deadlines. No infrastructure controls are available through the web interface.

See [FRONTEND_STATUS.md](./FRONTEND_STATUS.md) for measured results and known limits.

For the optional desktop browser regression, install Microsoft Edge and make playwright-core available to the harness. This test creates real local demo orders. Run only when other workloads have finished.

```powershell
npm install --prefix "$env:TEMP\tomato-browser" playwright-core --no-audit --no-fund
$env:NODE_PATH = "$env:TEMP\tomato-browser\node_modules"
node backend/scripts/verify-browser.mjs
```

For an isolated local HTTPS rehearsal of the AWS stack, run `node backend/scripts/verify-public-demo.mjs` with the same browser dependencies. Use `EVAL_ORIGIN=https://localhost` and `EC2_HTTPS_BIND=127.0.0.1:18445` in the test configuration. The script mocks all external tile requests, checks origin-only referrers and attribution, and runs the minimum and maximum simulations against the local demo API. It takes about two minutes and consumes two demo runs. Never point it at production.

Use a separate shell for the normal development or evaluator instructions below. Do not reuse the sandbox COMPOSE_FILE, project name or database variables there.

## Status and URLs

### Feature status on 26 December 2026

AWS revision [c9f0b8c](https://github.com/SD-Priyanshu/tomato-live/commit/c9f0b8c) was deployed on 26 December. [CI #11](https://github.com/SD-Priyanshu/tomato-live/actions/runs/51914252237) passed in 56 seconds. The test suites recorded 41 backend unit, 20 integration and 2 frontend passes. The optional external LLM test was intentionally skipped.

All four updated backend images built successfully. All nine containers were healthy. Public [liveness](https://tomato-live.duckdns.org/health/live) and [readiness](https://tomato-live.duckdns.org/health/ready) passed, as did **19/19 public HTTPS verifier checks**. The frontend worked in normal and incognito windows. An intermittent repeated-click concern could not be reproduced reliably. Its cause remains unknown.

| Implemented feature | Local verification | AWS evidence on 26 December |
|---|---|---|
| M1 JWT roles, validation and docs | Ownership, malformed input and schema tests passed | JWT workflow passed. Swagger reviewed for actors, order creation, webhook, tracking and support |
| M2 State and idempotency | Concurrent creation, transitions and cancellation race passed | Creation replay and delivery workflow passed |
| M3 Rider location | GEO bounds, stale exclusion and moving riders passed | Rider movement passed. The 60-second boundary was checked locally |
| M4 Async dispatch | Final-slot race, expiry handoff and 300 deliveries passed | Six riders delivered 12/12 orders in 27.2 s. Dispatch p95 was 1,005 ms with zero observed duplicate assignments or capacity violations |
| M5 Tracking and ETA | SSE authorization, snapshot, movement and Last-Event-ID replay passed | Live SSE passed. Remaining-stop ETAs of 164 s and 189 s matched independent route sums |
| M6 Signed payments | Forgery, stale signatures, amount, replay and paid gate checked | Signed payment and replay passed |
| M7 Support and ops | Named tools, access control, delay counts and mocked provider tested | Grounded deterministic fallback passed. External LLM inference remains disabled and unverified |
| Engineering | Clean builds, lint, typechecks and tests passed | Healthy deployment and 19/19 HTTPS checks |
| G1 and G2 | Race tests and simulator with 200/100 defaults and a 300-order option | Large AWS runs belong to the previous revision, detailed below |
| Bonus batching | Two-order stop sequence and capacity verified | Compatible batching passed. Incompatible destination and third order were rejected |
| Bonus surge | Nearest selection and scarcity scoring tested with surge off and on | Surge-aware assignment passed |
| Bonus rate limiting | Two local processes shared a Redis bucket | 12 of 72 requests throttled, then API recovered. Live test used one API instance |

See [AWS test results](AWS_TEST_RESULTS.md) for evidence by revision. Competition scoring remains with the evaluators.

The 26 December local run delivered 300/300 with 100 moving riders in **90.141 s** by database timestamps. No duplicate assignments, capacity violations, counter mismatches or workflow errors were observed. The CLI took 126 s including its fixed completion window. Use an isolated local API and worker, set `DURATION_SECONDS=85`, and run `npm --prefix backend run simulate -- --evaluation --all-moving`. Use the timing SQL in the AWS report against the matching local cohort.

- Local OpenAPI UI: `http://localhost:3000/docs`
- Local OpenAPI JSON: `http://localhost:3000/openapi.json`
- [Final submission audit and post-fix checklist](FINAL_SUBMISSION_AUDIT.md#post-fix-verification-26-december-2026)
- Architecture and invariants: [ARCHITECTURE.md](./ARCHITECTURE.md)
- AI assistance record: [AI_USAGE_LOG.md](./AI_USAGE_LOG.md)

## Local setup

Requirements: Node.js 22+, npm, Docker Compose v2. Docker is optional if PostgreSQL 17 and Redis 7 are already running.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Set JWT_SECRET to a random value of at least 32 characters.
# For evaluator testing, copy the published webhook fixture from PROBLEM_STATEMENT.md into .env.
npm --prefix backend ci
docker compose up -d postgres redis
npm --prefix backend run db:migrate
npm --prefix backend run db:seed
npm --prefix backend run dev
```

In another terminal:

```powershell
npm --prefix backend run dev:worker
# Run the smoke check from a third terminal after readiness succeeds.
npm --prefix backend run smoke
```

Or run the API, worker, migration step, PostgreSQL, and Redis as containers:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Populate .env before starting the API and worker.
docker compose up -d --build --wait
```

Compose starts a one-shot, non-destructive `prisma migrate deploy` service before the API/worker, then serves the web app at `http://localhost:5173`. The API remains available at `http://localhost:3000`. PostgreSQL and Redis data use named volumes. Redis is configured with AOF and `noeviction`, required for reliable BullMQ operation.

Environment values are validated at startup. `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and `PAYMENT_WEBHOOK_SECRET` are required. For evaluator testing, set `PAYMENT_WEBHOOK_SECRET` in the ignored local `.env` using the published fixture in [the brief](PROBLEM_STATEMENT.md). Use that fixture only for competition testing. Keep public demo credentials separate.

## Frontend development

The four role workspaces remain in frontend/src as reference components. The shipped entry opens Simulation. Use the isolated profile above for an interactive demo. Standalone Vite on port 5173 can preview the layout, but the local control profile accepts browser mutations only from the local port 15173 origin. Rebuild the web service after edits with `docker compose up -d --build web` in the sandbox shell.

Build the static frontend with `npm --prefix frontend ci; npm --prefix frontend run build`. For a standalone static deployment, set `VITE_API_BASE_URL` at build time to the API origin and configure the API's `CORS_ORIGIN` to the frontend origin. The web server or ingress must forward `/api`, `/health`, `/docs`, and `/openapi.json` to the API. Do not buffer `/api/orders/:id/track` responses; use long-lived upstream timeouts for SSE. Alternatively, the Compose web image serves the frontend and reverse-proxies API and SSE traffic on the same origin.

## Demo logins

`npm --prefix backend run db:seed` creates local-only accounts with the same demo password, `tomato-demo-123`:

| Role | Email |
|---|---|
| Customer | `customer@tomato.local` |
| Restaurant | `restaurant@tomato.local` |
| Rider | `rider@tomato.local` |
| Admin | `admin@tomato.local` |

These accounts are for local API testing only. The seed aborts in production. The simulation page creates its own actors on the server and requires no seeded login.

## Evaluation hook and fixture menu

The actor hook is disabled by default. Set `ENABLE_EVAL_HOOKS=true` for a test deployment. Each call creates fresh identities and leaves existing records intact. Evaluator actors share the same rider pool and demand calculations. Overlapping geographic cohorts may compete for offers. Use separate disposable services for strict isolation or widely separated locations for benchmark cohorts. AWS routes public demo traffic to separate services and data stores.

```powershell
$body = '{"riders":100,"restaurants":5,"customers":20,"near":{"lat":28.6139,"lng":77.209},"rider_capacity":2}'
Invoke-RestMethod -Method Post http://localhost:3000/api/eval/actors -ContentType 'application/json' -Body $body
```

The response follows the required `riders`, `restaurants`, and `customers` contract. By default restaurant rows contain only id and token. With the optional X-Include-Menu header set to true, each restaurant additionally includes `menu_items` with fixture item IDs: Tomato meal is 500 minor currency units, Paneer meal is 750. The hook accepts at most 100 riders, 20 restaurants, 100 customers, and rider capacity 10.

## API flow

All protected routes use `Authorization: Bearer <token>`. Login with `POST /api/auth/login` and `{ "email": "...", "password": "..." }`. Request errors use `{ "error": { "code", "message", "request_id", "details" } }`.

API clients can use `GET /api/restaurants` for active menus and `GET /api/orders` for the authenticated actor's own orders (or admin order board). Riders can discover their own rider ID and persisted route through `GET /api/riders/me`; these additions are role-scoped and do not alter evaluator request/response contracts.

1. A customer creates an order with an `Idempotency-Key` header and:
   ```json
   {
     "restaurant_id": "<restaurant UUID>",
     "items": [{ "menu_item_id": "<menu item UUID>", "quantity": 1 }],
     "delivery_location": { "lat": 28.615, "lng": 77.211 }
   }
   ```
   `total` is computed from stored menu prices and is an integer in minor currency units. Reusing the same key and payload returns the original response; changing the payload returns 409.
2. The simulation signs a payment event server-side and posts it to the webhook. A separate customer mock route is available in development. For an evaluator-style request, use `npm --prefix backend run payment:mock -- http://localhost:3000 <order-id> <amount-minor>` with `PAYMENT_WEBHOOK_SECRET` set. The signature is HMAC-SHA256 of `<unix timestamp>.<raw JSON bytes>`; header format is `X-Signature: t=<seconds>,v1=<64 hex chars>`. The secret never goes to the frontend.
3. The owning restaurant changes status to `ACCEPTED`, then `READY`. Acceptance before payment is rejected. READY is committed with an outbox event and dispatch work is asynchronous.
4. A rider client sends `POST /api/riders/:id/location`, polls `GET /api/riders/:id/offers`, then accepts a live offer at `POST /api/riders/:id/offers/:offerId/accept`. The dashboard simulator targets a five-second ping cycle. Offer deadlines are database-clock based; the default is 30 seconds. The assigned rider changes the order to `PICKED_UP`, then `DELIVERED`.
5. The owning customer opens `GET /api/orders/:id/track` as an SSE stream. Use an HTTP fetch stream for bearer authentication (native `EventSource` cannot set Authorization). Events include a snapshot, versioned status updates, rider locations, ETA estimates, stale-location notices and delivery.
6. `POST /api/support/ask` accepts `{ "order_id": "...", "question": "..." }`. The offline router calls `get_order_status`, `get_order_eta` and `classify_delay_reason` for the response fields and `get_rider_location` for location questions. It answers from authorized records with `mode: "fallback"`. External inference remains disabled and unverified.

All prices and webhook amounts use the same integer minor-unit representation. No currency conversion is performed. Cancellation of a paid order sets `REFUND_PENDING`; an external refund provider is not implemented.

## Configuration and feature flags

See [.env.example](./.env.example). `ENABLE_BATCHING`, `ENABLE_SURGE`, and `ENABLE_RATE_LIMIT` default to enabled. Batching allows at most two active orders per rider and caps extra route detour at 1.5 km while limiting the first customer's added distance. Surge adjusts rider scarcity scoring by a bounded amount; it never changes the customer price. Redis token buckets are actor-scoped (IP-scoped for login/unauthenticated requests) and fail with 503 if Redis is unavailable.

The LLM integration expects an OpenAI-compatible `/chat/completions` endpoint configured by `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`. Never send customer addresses or credentials to a provider. No live provider call is claimed unless its credentials are configured and the deployment is tested.

## Scripts and checks

Install both lockfiles with `npm --prefix backend ci` and `npm --prefix frontend ci`. Frontend checks reuse the backend ESLint and Vitest installations. Run `npm --prefix frontend run lint`, `npm --prefix frontend run typecheck`, `npm --prefix frontend test` and `npm --prefix frontend run build`. The frontend build itself only needs frontend dependencies.

```text
npm --prefix backend run dev                 API development server
npm --prefix backend run dev:worker           Worker development process
npm --prefix backend run build                Prisma client generation + TypeScript build
npm --prefix backend start                    Production API
npm --prefix backend run start:worker         Production worker
npm --prefix backend run lint                 ESLint
npm --prefix backend run typecheck            TypeScript check
npm --prefix backend test                     Unit tests
npm --prefix backend run test:integration     PostgreSQL/Redis integration tests
npm --prefix backend run test:race            Focused concurrent-idempotency test
npm --prefix backend run simulate             HTTP end-to-end simulator
npm --prefix backend run simulate -- --evaluation  300-order target simulator
npm --prefix backend run payment:mock -- <url> <order-id> <amount-minor>
npm --prefix backend run smoke                Health/OpenAPI/docs smoke checks
```

Run the k6 workload (after enabling evaluation actors and setting the payment secret):

```powershell
k6 run -e BASE_URL=http://localhost:3000 -e PAYMENT_WEBHOOK_SECRET=<local-secret> backend/scripts/load-test.js
```

The k6 scenario drives 100 rider virtual users and 300 order workflows over 120 seconds. It reports API/workflow percentiles and failures; run it only against an isolated test deployment. The Node simulator supports deterministic seed, bounded actor counts, duration, and optional local read-only database invariant checks. It does not write directly to the database.

`npm --prefix backend run test:integration` requires a migrated PostgreSQL database and Redis at `127.0.0.1`; use `DATABASE_URL` and `REDIS_URL` to override. The suite creates isolated actors and deletes its fixture data afterward.

## Deployment

The current AWS verification is dated [26 December](AWS_TEST_RESULTS.md). The following large workloads are historical results from the previous revision.

The [AWS deployment guide](AWS_DEPLOYMENT.md) covers the isolated evaluator and public demo stacks. On 25 December 2026, revision `e9b7c75` delivered all 510 internal benchmark orders on one Mumbai EC2 m7i-flex.large. The 200- and 300-order runs completed delivery in 89.213 and 90.043 seconds respectively. Both scripts ran for 125 seconds including a fixed completion window.

On 25 December the separate public HTTPS verification passed all 19 checks and delivered one additional order, bringing the total to 511. Grounded AI support fallback passed. Live external LLM inference remains unverified. See [AWS test results and reproduction commands](AWS_TEST_RESULTS.md).

For the free Render configuration, follow [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md) and review the [resource-constrained results](RENDER_TESTS.md). The hosted API and worker run as separate processes in one Docker service. The frontend is a Static Site. Portfolio mode enables a bounded cross-origin dashboard. Competition mode reserves the backend for evaluator traffic. Check the shared workspace limits before provisioning anything.

The backend Docker image runs as a non-root user and can serve independent API and worker processes. The frontend is a separate static Nginx image (`frontend/Dockerfile`); it contains no backend credentials and proxies `/api` (including SSE), health, and API docs to the API service. `docker compose up -d --build --wait` builds both images for the standard local stack; the API still performs the signed webhook verification. For production, run a persistent API and worker against private managed PostgreSQL and Redis, and serve the frontend behind HTTPS. Run `npm --prefix backend run db:migrate` as a release step, set required environment variables, set `CORS_ORIGIN` if the frontend is on a different origin, and configure ingress/proxy timeouts and buffering for SSE. `/api/payments/mock` returns 404 in production. No Stripe, Razorpay, or other payment-provider integration is included or required; the evaluator-facing signed webhook contract remains available with the configured secret. Set `ENABLE_EVAL_HOOKS=true` only for evaluation. Readiness checks database, Redis, and worker heartbeat; liveness checks only the API process. For dated deployment measurements, see [AWS test results](AWS_TEST_RESULTS.md).

## Evaluation release and local verification

The local dashboard uses the control profile. Use `/docs` as the evaluator landing page. The competition API returns HTTP 403 for demo sessions. On AWS, the reverse proxy routes public demo requests to a separate portfolio API. The separate hosted portfolio mode enables demo sessions with public evaluation disabled. The evaluator API excludes the root development env file and uses explicit Compose settings. External inference stays off. All five long-running evaluation services restart unless stopped. Migration runs once per release.

The default stack leaves actor creation off. Use a separate Compose project for the competition. Keep local settings in ignored .env or the host secret manager. Supply EVAL_JWT_SECRET with at least 32 fresh random characters, EVAL_ORIGIN with the HTTPS frontend origin and PAYMENT_WEBHOOK_SECRET with the value required by the brief. Use a dedicated database and Redis. Never reuse the publicly specified evaluator value for real payments.

```powershell
docker compose -p tomato-eval -f compose.yaml -f compose.eval.yaml up -d --build --wait
```

Use a Compose release supporting !reset. Never seed the evaluator with the documented development logins. Restrict the web port to the TLS proxy and close direct access from the internet. Only the web service publishes a port in this profile. Put the web service behind HTTPS and permit long-lived SSE requests. Set WEB_HOST_PORT to a free port. Local development supports API_HOST_PORT and WEB_HOST_PORT (defaults 3000 and 5173). The evaluator profile runs production API and worker, enables evaluator actors, disables demo payment, and proxies /api, /health, /docs and /openapi.json. Use isolated generated actors, never real accounts. The development stack and evaluation stack must have different project names and free host ports.

### Support configuration

Keep `ENABLE_EXTERNAL_LLM=false` while provider eligibility is unconfirmed. A populated key and model alone cannot start inference. The API reads the repository root .env from both source and compiled entry points. Process settings take precedence. Keep credentials out of the browser, build arguments and logs. Compose passes an explicit list of dispatch settings to the worker. Avoid printing resolved Compose configuration because it can contain secrets.

Support requests have a 32-second browser deadline. The control API allows 28 seconds and each of the two provider calls allows 12 seconds. Payment questions include the recorded payment state. Rider location questions include rounded coordinates and a timestamp only for a fresh active assignment with available coordinates. Stale or terminal orders disclose no location.

Run `npm --prefix backend test` for the offline regressions. On the isolated seeded control stack with inference disabled, set `$env:SUPPORT_ONLY="1"` and run `node backend/scripts/verify-browser.mjs` with playwright-core and Edge available. This creates eight simulated orders and checks the selected order in AI Support. Remove the SUPPORT_ONLY environment variable to restore the full browser suite. The separate live integration test has an additional explicit opt-in and stays skipped by default.

The provider selects authorized read-only tools, receives tool results and chooses a verified response. Unsupported arguments, malformed output, unknown claims and provider failures trigger deterministic fallback. Check the response mode before claiming AI success.

### Regression runs

Run tests only against dedicated services with migrated PostgreSQL and isolated Redis. The following commands assume BASE_URL, DATABASE_URL and PAYMENT_WEBHOOK_SECRET refer to the same isolated deployment. Set SIM_LAT to separate geographical cohorts. Use a fresh stack when measuring performance.

```powershell
npm --prefix backend run simulate -- --all-moving
npm --prefix backend run simulate -- --evaluation --all-moving
npm --prefix backend run simulate -- --evaluation
```

The first two use 100 moving riders and 200 or 300 orders. The third retains silent riders and ignored offers. DURATION_SECONDS controls injection, followed by a drain. Set it below 120 to leave time for deliveries. Workflow latency covers creation through READY. Dispatch latency uses PostgreSQL READY to first offer. Database checks require DATABASE_URL. Each run filters by newly created order and rider IDs. Workflow errors, incomplete creation, all-moving delivery shortfalls and invariant failures exit nonzero.

The destructive worker test is restricted to a disposable compose.audit.yaml project named tomatofinal. Use a fresh AUDIT_JWT_SECRET in the same shell for both services and replica. It kills the QA worker and restarts it in a finally block.

```powershell
docker compose -p tomatofinal -f compose.audit.yaml up -d --build --wait
docker compose -p tomatofinal -f compose.audit.yaml run -d --no-deps --name tomatofinal-replica -p 127.0.0.1:13001:3000 api
$env:RUN_ISOLATED_CRASH_TEST="tomatofinal"
node backend/scripts/qa-recovery.mjs
```
