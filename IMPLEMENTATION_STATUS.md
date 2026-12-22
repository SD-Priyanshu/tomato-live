# Implementation status

Updated: 2026-12-22

## Simulation dashboard

Open **http://127.0.0.1:15173** on the isolated stack. In **Simulation**, set riders and orders, then click **Start Simulation**. No login is needed. **Test Scenarios** runs individual backend checks. **AI Support** answers questions about orders from the latest simulation. The header links to Swagger.

Role workspaces remain in source outside the main journey. The evaluator profile keeps management actions disabled. See [FRONTEND_STATUS.md](./FRONTEND_STATUS.md) for limits and [TEST_RESULTS.md](./TEST_RESULTS.md) for measurements.

## Previously verified role workspaces and backend

- [x] Role-based React/TypeScript workspaces use the real API for customer, restaurant, rider, and admin data and actions.
- [x] Rider location can be selected on the map without browser geolocation. Start/stop simulated movement posts a new location to the backend every five seconds; with an assignment, movement follows the backend's next route stop.
- [x] Mock payment remains development-only. The server builds the exact webhook event, signs `<timestamp>.<raw JSON bytes>` with HMAC-SHA256, and passes it through the same signature verifier as `POST /api/payments/webhook`. The server validates the order amount and uses a stable event ID for idempotent repeats. No secret is returned to or bundled into the frontend.
- [x] The local Compose demo build enables the mock-payment UI; the API mock route remains disabled when `NODE_ENV=production`.
- [x] `PAYMENT_WEBHOOK_SECRET` in the ignored local `.env` is configured to the evaluator-specified value. `.env.example` remains blank; do not commit `.env` or use the evaluation value in production.
- [x] Order placement, payment, restaurant transitions, outbox/queue dispatch, offer acceptance, rider status transitions, SSE tracking, location/ETA updates, and capacity release are covered by an API-driven integration workflow.

## Earlier verification before the simulation redesign

| Check | Result |
|---|---|
| `npm run build` | Passed in a clean temporary source copy after the in-place Windows build encountered a locked Prisma DLL |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| `npm test` | Passed 5 unit tests |
| `npm run test:integration` | Passed 15 tests with one optional live-provider skip against PostgreSQL and Redis with the exact evaluator webhook secret |
| Full API lifecycle integration | Passed: order creation, signed mock payment/replay, restaurant acceptance and READY, rider ping, asynchronous outbox/BullMQ dispatch, offer acceptance, SSE snapshot/status/location/ETA events, pickup, delivery, and zero active/reserved rider capacity |
| Web frontend build | Passed with `VITE_ENABLE_MOCK_PAYMENTS=true` |
| `docker compose config --quiet` | Passed |
| `docker compose build api web` | Passed |
| Browser workflow | Passed: map pin, backend location update, five-second movement, real offer, acceptance, pickup, delivery, and capacity release |
| Local service check | API readiness and frontend HTTP 200 after restart |

Headless Edge exercised two simultaneous orders through the four seeded dashboards. See TEST_RESULTS.md for measured outcomes and scope.

## Known limitations and pending work

- Simulated rider movement advances in small straight-line steps toward route stops; it is not GPS, a road-network route, or a live traffic model. ETA is an estimate from the backend's distance model.
- No Stripe, Razorpay, or other payment-provider integration is included or required. `/api/payments/mock` returns 404 in production; signed webhook verification remains available with the configured secret.
- Development and isolated production-mode Compose stacks passed local smoke checks. The repeat evaluator workload delivered 300 orders within 96.354 seconds of the first order.
- The API image build reported two moderate npm dependency advisories. A broader dependency/security audit is intentionally left for the requested independent Codex verification.
- Public hosting, production secret-manager configuration and live model access remain unverified.
- OpenStreetMap tiles require browser internet access.

Before deployment, set secrets through the hosting secret manager, enable evaluation hooks only when required, and independently review the dependency advisories and deployment configuration.
