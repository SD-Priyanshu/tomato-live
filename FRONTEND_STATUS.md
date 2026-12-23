# Tomato Live delivery simulation

Open **http://127.0.0.1:15173** on the isolated stack. In **Simulation**, set riders and orders, then click **Start Simulation**. No login is needed. **Test Scenarios** runs individual backend checks. **AI Support** answers questions about orders from the latest simulation. The header links to Swagger.

The map uses reported rider locations, restaurant coordinates and delivery destinations. Dashed lines connect remaining stops. The activity list uses stored order events, offers and assignments. It never infers arrival or a selection reason from a marker. Results freeze before cleanup. Technical Details is collapsed by default.

## Verified behavior

- [TEST_RESULTS.md](TEST_RESULTS.md) records the repeated 200 and 300 order measurements, original CLI path, browser test and independent SQL checks.
- Access, bounded inputs, overlap, cancellation, order scope and absence of generated JWTs in the tested control responses were checked by backend/scripts/verify-control.mjs. Scripts do not expose Docker, shell execution or database deletion through HTTP.
- Edge used real API traffic and five-second moving rider loops. The browser harness in backend/scripts/verify-browser.mjs checks session isolation, UI navigation, live results and scenario verdicts. No live model key was supplied. Fallback support was observed.

## Operating limits

Use only synthetic test data in the dedicated local stack. Seeded demo credentials are intentionally discoverable. Do not expose that stack publicly. The demo can only inspect and stop its own runs. The separate admin API retains its existing authentication. Aggregate summaries remain visible through the control overview.

One management process owns up to 24 in-memory reports in demo mode. Restarting clears them. Snapshots refresh about once per second and HTTP activity is bounded to the latest 600 entries. Full order transitions are read from PostgreSQL. Short-lived reservations can disappear between frames. The worker decision feed samples the last scored offer. Queue failure counts inspect up to 500 retained failures per queue. These are run diagnostics, not a permanent telemetry archive.

Only positions actually sent are plotted. A rider silent from startup has no point. The map needs network access for OpenStreetMap tiles, but local overlays remain interactive without them. Routes are stop sequences, not street navigation. Simulated positions are synthetic API pings. One customer SSE stream is sampled per ordinary run. Other order ETAs use the shared server route calculation. Completed reports precede isolated cleanup, while support reads the current database state.

The offline and ignored-offer scenarios wait for actual deadlines. No public control can kill a worker, disable dependencies or toggle evaluator flags. The existing disposable infrastructure test remains separate. The optional external LLM and hosted public access remain unverified.

## Final Scenario Lab execution

All 21 passed consecutively using backend/scripts/verify-control.mjs. The support test checks grounding and declared mode. It does not require a paid external connection.

| Scenario | Result | Checked behavior |
|---|---|---|
| Nearest eligible rider | PASS | The closer free rider gets the first offer. |
| Idempotent checkout | PASS | One persisted order and one returned ID. |
| Concurrent acceptance | PASS | Exactly one assignment and one active slot. |
| Capacity exhaustion | PASS | The second order waits without a reservation. |
| No supply | PASS | A failed search retries and produces an offer. |
| Offline threshold | PASS | The rider becomes offline and receives no offer. |
| Reconnect a rider | PASS | The rider becomes eligible on a retry. |
| Ignored offer | PASS | The offer expires and its reservation is released. |
| Reassignment | PASS | The next eligible rider receives the retry. |
| Late acceptance | PASS | HTTP 409 and no late assignment. |
| Illegal transition | PASS | HTTP 409 and unchanged order. |
| Webhook replay | PASS | Only one payment event and one PAID transition. |
| Invalid signature | PASS | HTTP 401 and payment stays pending. |
| SSE reconnect | PASS | Two snapshots and a changed live ETA. |
| Compatible batch | PASS | Two assignments with pickup before each drop. |
| Incompatible destination | PASS | No second offer while the route is incompatible. |
| Third order | PASS | Two assignments and no third reservation. |
| Remaining-stop ETA | PASS | Both ETAs match the stops through their own drop. |
| Local scarcity | PASS | A bounded scarcity penalty changes the nearest choice. |
| Distributed throttling | PASS | A shared 429 budget replenishes after waiting. |
| Grounded support | PASS | Support matches persisted facts and declares its mode. |
