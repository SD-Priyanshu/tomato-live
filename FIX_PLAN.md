# Submission priorities

## P0 - evaluator access
1. Enable ENABLE_EVAL_HOOKS=true on the isolated evaluator deployment and set its prescribed webhook test value. Main local stack currently returns 404 for actor creation. Confirm exact actor fields and signed payment from the public URL. Keep development mock payment and demo credentials out of production.
2. Verify public repository creation time, genuine five-day commit trail, secret history, live HTTPS URL and incognito docs/SSE. No .git here. Keep Redis and PostgreSQL private and use a unique production JWT secret. Never fabricate commits.

## P1 - mandatory
1. Configure an authorized LLM provider, model and key. Capture redacted successful tool calls, reject unrelated orders and compare the final answer to facts. Preserve grounded output and avoid classifying an immediately assigned rider as delayed.
2. Map malformed JSON and size errors to 400/413. Add contract assertions for auth, same-status retries, actor shape, webhook replay and /docs redirect.
3. Add automated competing acceptance, cancellation versus pickup, duplicate job and crash-recovery tests. Monitor dispatch latency, reservation counters and stale heartbeat during dependency failure.

## P2 - reliability and bonus
- Add all-moving simulator mode, per-run IDs, separate request and dispatch latency, cohort-only expiry and hard failure conditions. Preserve the offline scenario.
- Calculate surge from fresh free slots including pending reservations. Record why the winner changed. Test flag-off, fairness and zero supply.
- Assert pickup-before-dropoff sequence, third-order refusal, incompatible routes and remaining-stop ETA. Retain multi-instance rate-limit regression.

## P3 - frontend and documentation
- Run browser workflows for each role, map movement, support and reconnect. Label fallback and distinguish feature flags from live decisions.
- Document local ports and seeding, add CI frontend build and record actual AI review and verification history.

## Completed during audit
Shared OpenSSL base, worker-specific probe, configurable local ports, Nginx DNS refresh and web dependency restart. No dispatch, payment or order business rules changed. See TEST_RESULTS.md for reproduction details.

