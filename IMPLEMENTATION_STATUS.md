# Implementation status

Updated: 2026-12-22

## Completed implementation

- [x] Role-based React/TypeScript workspaces use the real API for customer, restaurant, rider, and admin data and actions.
- [x] Rider location can be selected on the map without browser geolocation. Start/stop simulated movement posts a new location to the backend every five seconds; with an assignment, movement follows the backend's next route stop.
- [x] Mock payment remains development-only. The server builds the exact webhook event, signs `<timestamp>.<raw JSON bytes>` with HMAC-SHA256, and passes it through the same signature verifier as `POST /api/payments/webhook`. The server validates the order amount and uses a stable event ID for idempotent repeats. No secret is returned to or bundled into the frontend.
- [x] The local Compose demo build enables the mock-payment UI; the API mock route remains disabled when `NODE_ENV=production`.
- [x] `PAYMENT_WEBHOOK_SECRET` in the ignored local `.env` is configured to the evaluator-specified value. `.env.example` remains blank; do not commit `.env` or use the evaluation value in production.
- [x] Order placement, payment, restaurant transitions, outbox/queue dispatch, offer acceptance, rider status transitions, SSE tracking, location/ETA updates, and capacity release are covered by an API-driven integration workflow.

## Verification actually run

| Check | Result |
|---|---|
| `npm run build` | Passed after pausing the local API/worker to release the Windows Prisma engine file lock |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| `npm test` | Passed: 4 unit tests |
| `npm run test:integration` | Passed: 10 tests against PostgreSQL and Redis with the exact evaluator webhook secret |
| Full API lifecycle integration | Passed: order creation, signed mock payment/replay, restaurant acceptance and READY, rider ping, asynchronous outbox/BullMQ dispatch, offer acceptance, SSE snapshot/status/location/ETA events, pickup, delivery, and zero active/reserved rider capacity |
| Web frontend build | Passed with `VITE_ENABLE_MOCK_PAYMENTS=true` |
| `docker compose config --quiet` | Passed |
| `docker compose build api web` | Passed |
| Browser workflow | Passed: map pin, backend location update, five-second movement, real offer, acceptance, pickup, delivery, and capacity release |
| Local service check | API readiness and frontend HTTP 200 after restart |

The browser walkthrough completed the existing local demo order (`DD377BD3`): it is now `DELIVERED` and the rider has no active or reserved assignments. The integration test uses its isolated test database and removes its fixtures.

## Demonstrate the workflow

Use the step-by-step local instructions in [README.md](./README.md#demo-logins). In short: start the API and worker, place an order as the customer, complete mock payment, accept and mark it ready as the restaurant, then as the rider select a map pin near the restaurant, send it, start movement, accept the offer, confirm pickup, and complete delivery. The customer tracking view receives backend SSE and ETA updates. Browser geolocation permission is not needed.

## Known limitations and pending work

- Simulated rider movement advances in small straight-line steps toward route stops; it is not GPS, a road-network route, or a live traffic model. ETA is an estimate from the backend's distance model.
- No Stripe, Razorpay, or other payment-provider integration is included or required. `/api/payments/mock` returns 404 in production; signed webhook verification remains available with the configured secret.
- Docker images were built but the Compose stack was not started because the local API, worker, PostgreSQL, and Redis services were already running. Local API/worker operation and readiness were checked separately.
- The API image build reported two moderate npm dependency advisories. A broader dependency/security audit is intentionally left for the requested independent Codex verification.
- No live deployment, production secret-manager configuration, load/throughput benchmark, or external LLM provider call was performed.
- OpenStreetMap tiles require browser internet access.

Before deployment, set secrets through the hosting secret manager, enable evaluation hooks only when required, and independently review the dependency advisories and deployment configuration.
