# Evaluator contract | regression 22 December 2026

Paths under backend/src/modules use the corresponding router.ts unless specified. All routes below exercised locally. Bearer JWT required except evaluator actors, signed webhook and docs. Route points belong to the parent M area in AUDIT_REPORT.md. No per-route weights published.

|Method and path|Status and source|Observed contract and remaining risks|
|---|---|---|
|POST /api/eval/actors|VERIFIED M1 auth and backend/src/app.ts|With ENABLE_EVAL_HOOKS=true in QA, riders, restaurants, customers, near {lat,lng}, rider_capacity returned 201. Rider id/token/capacity, customer id/token, Restaurant id/token only by default. Local clients can opt in to menu_items with X-Include-Menu true. Production evaluator override enables the route. Standard development keeps it disabled.|
|POST /api/orders|VERIFIED M2 orders|Customer, Idempotency-Key, restaurant_id, items with menu_item_id and quantity, delivery_location {lat,lng}. 201 id/status/total, PLACED and 500 minor units in probe. Same ID on retry, missing key 400.|
|POST /api/orders/:id/status|VERIFIED M2 orders|JSON status and optional reason. Restaurant ACCEPTED then READY, assigned rider PICKED_UP then DELIVERED returned 200. Unpaid and invalid customer transition 409. Restaurant cancellation before pickup with reason 200. Customer READY cancellation 409.|
|POST /api/riders/:id/location|VERIFIED M3 riders|Rider lat/lng, optional timestamp in ms. 200 received/server_time, bucket exhaustion 429.|
|GET /api/riders/:id/offers|VERIFIED M4 riders|Rider 200 offers array containing offer_id and order_id or empty.|
|POST /api/riders/:id/offers/:offerId/accept|VERIFIED M4 riders and dispatch/service.ts|Rider POST without required body, 200 order_id/rider_id/status. Duplicate calls return success for same assignment. Late 409.|
|GET /api/orders/:id|VERIFIED M1/M2 orders|Owner 200 id/status/total/payment_status/version. Invalid JWT 401, different customer 403.|
|GET /api/orders/:id/track|VERIFIED M5 tracking|Owning customer 200 text/event-stream. snapshot, status, rider_location, eta, tracking_stale, delivered. Integration missing JWT 401, unrelated customer 403.|
|POST /api/payments/webhook|VERIFIED M6 payments|JSON id, type payment.succeeded, data order_id/amount. X-Signature t=unix_seconds,v1=hex HMAC-SHA256 over timestamp, dot and exact body. Evaluator secret matched locally without displaying it. 200 processed, exact retry idempotent, modified 401, unknown 404, wrong amount 409.|
|POST /api/support/ask|PARTIAL M7 support|Customer order_id and question returned 200 answer/status/eta_seconds/delay_reason/as_of/mode with fallback. Live tool use unverified.|
|GET /docs|VERIFIED M1 backend/src/app.ts|Direct /docs and /docs/ returned 200, with /openapi.json available through Nginx.|

Malformed JSON now returns 400 INVALID_JSON. Payloads above 64 KiB return 413 PAYLOAD_TOO_LARGE, including the signed webhook route. Verified in integration tests. Support tool calling passed with mocked provider responses and rejected foreign arguments and fabricated output. Live provider behavior remains unverified.
