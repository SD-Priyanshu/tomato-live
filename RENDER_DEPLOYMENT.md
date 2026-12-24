# Tomato Live on Render

Use this manual setup for a public **test environment**. Nothing here creates services automatically. See [local results](RENDER_TESTS.md) before relying on the competition benchmark. Keep the local Docker workflow in [README](README.md) for development.

## 1. Check the ₹0 budget before creating anything

Sign into the existing account. Open workspace **Billing**, **Usage** and the service list. Check the actual plan and remaining allowances. Never change Trello Clone, its environment groups, its databases or its billing. Create only new Tomato resources. Stop if a card, upgrade, paid verification, paid add-on or nonzero price is required. Render documents usage without a payment method, but eligibility for this account has not been checked. If the workspace already has billing enabled, verify a hard zero overage limit without changing shared settings, or stop.

| Resource | Published Free or Hobby allowance | Consequence |
|---|---|---|
| Docker web | 0.1 CPU, 512 MB RAM, one instance | API and worker share CPU. The service sleeps after 15 minutes without inbound traffic. Waking takes roughly a minute. |
| Postgres | 0.1 CPU, 256 MB RAM, 1 GB storage | One active free database per workspace, no managed backups, expires 30 days after creation. |
| Key Value | 25 MB, 50 connections | One free instance per workspace. All keys can disappear on restart. |
| Static Site | Free global CDN | Static assets and API responses count toward outbound bandwidth. |
| Workspace | 750 free web hours per calendar month, current Hobby includes 5 GB outbound and 500 Starter pipeline minutes | Two always-awake web services exceed the hour pool. Exhausting bandwidth or hours can suspend other apps, including Trello. Exhausted minutes can block builds. |

Check the [instance table](https://render.com/docs/blueprint-spec), [free restrictions](https://render.com/docs/free), [bandwidth](https://render.com/docs/outbound-bandwidth), [build minutes](https://render.com/docs/build-pipeline) and [static site terms](https://render.com/docs/static-sites). Legacy plans can differ. If either free datastore slot is taken, **stop**. Never share queues, keys or schemas with Trello. If you need guaranteed isolation from shared quotas, this workspace cannot provide it. Disable unnecessary deploys and external uptime pings. Monitor usage after launch.

## 2. Create services in this order

Review and publish the project to your own Git repository manually when ready. Verify that no environment files, credentials, database dumps or logs are included. Use the same reviewed branch for both builds. Select **Singapore** for all regional services if Free is offered for all three there. Otherwise choose one common available Free region before creating any of them. Accept unique suffixes if the suggested names are taken. Record the actual URLs, including Render's suffixes.

1. **New → Postgres**. Name `tomato-live-db`, database `tomato_live`, PostgreSQL 17 if available, **Free**. Leave credentials generated. Under Networking remove external IP entries including the default all-addresses rule. Save the Internal Database URL privately. Record the expiry shown in the dashboard. [Postgres connectivity](https://render.com/docs/postgresql-creating-connecting).
2. **New → Key Value**. Name `tomato-live-kv`, **Free**, eviction policy **noeviction**, external access disabled. Use a dedicated instance. Enable internal authentication where available and copy its matching internal Redis URL. The queue must reject writes under pressure instead of silently evicting jobs. [Key Value configuration](https://render.com/docs/key-value).
3. **New → Web Service**. Connect this repository, name `tomato-live-api`, runtime **Docker**, instance **Free**, Root Directory `backend`, Docker Build Context Directory `.`, Dockerfile Path `./Dockerfile.render`. Use the default Docker build, leave Docker Command and pre-deploy command blank. The image runs `node render.mjs`. No disk, replica, cron job or separate background service. Set Auto-Deploy **Off** and Health Check Path `/health/ready`. Set the variables below. Initially use the expected site origin, then correct it after step 4. Record the web service HTTPS URL. [Web services](https://render.com/docs/web-services) and [probes](https://render.com/docs/health-checks).
4. **New → Static Site**. Same repository and branch, name `tomato-live`, Root Directory `frontend`, Build Command `npm ci && npm run build`, Publish Directory `dist`, Auto-Deploy **Off**. There is no start command. Use the free static CDN. Set `NODE_VERSION=22.x` and `VITE_API_BASE_URL` to the actual HTTPS web service origin, e.g. `https://tomato-live-api.onrender.com`, without a path, trailing slash or `/api`. Do not add other backend settings to the site. Rebuild after changing Vite variables.
5. Copy the actual static site origin, e.g. `https://tomato-live.onrender.com`, to the API's `CORS_ORIGIN`. Save and deploy the API. Use one exact HTTPS origin, no trailing slash, wildcard, port, path or comma-separated list. No proxy rewrite is needed. The browser uses this API origin for the demo, Swagger and authenticated tracking.

### Backend environment

Enter values under the **web service** Environment tab only. Do not upload the development .env. Generate secrets privately with the dashboard generator or a password manager. Use independent random values of at least 32 bytes encoded as hex. Do not paste them in chat, screenshots or source control.

| Variable | Competition | Portfolio |
|---|---|---|
| NODE_ENV | production | production |
| HOSTED_MODE | competition | portfolio |
| ENABLE_EVAL_HOOKS | true | false |
| JWT_SECRET | fresh private random value | rotate to invalidate evaluation tokens |
| PAYMENT_WEBHOOK_SECRET | exact published test value in the Payment webhook paragraph of [PROBLEM_STATEMENT.md](PROBLEM_STATEMENT.md) | new independent private random value |
| DATABASE_URL | private internal Postgres URL | same until migration, then pooled TLS URL |
| DIRECT_URL | leave unset | direct TLS URL after migration |
| REDIS_URL | internal Key Value URL | dedicated Tomato instance |
| CORS_ORIGIN | exact site origin | same site origin |
| ENABLE_RATE_LIMIT | true | true |
| ENABLE_EXTERNAL_LLM | false | false |
| WORKER_CONCURRENCY | 3 | 3 |
| LOG_LEVEL | warn | warn |
| OFFER_TTL_SECONDS / RIDER_OFFLINE_SECONDS | 30 / 60 | 30 / 60 |
| ENABLE_BATCHING / ENABLE_SURGE | true / true | true / true |

Leave PORT to Render (normally 10000). Keep 3001 private for worker readiness. Leave LLM keys, local control flags and mock payment overrides unset. The image runs production Prisma migrations on every start and never seeds. An invalid mode or failed migration prevents startup. The competition signing value is public test material. Anyone can create test actors and sign test payments during evaluation. Use synthetic data only.

**Isolation choice.** Run portfolio mode first for a bounded interactive rehearsal. Switch to competition mode before submission on December 27, 2026, and leave it active until evaluation is over. In competition mode the dashboard explains that public runs are paused. Submit the API URL and `/docs`. One free CPU and one queue cannot guarantee that concurrent public simulations will leave official workloads unaffected. Do not enable both simultaneously. To reopen the dashboard after results on January 11, 2027, change the mode, hooks and secrets together and redeploy. Keep both service URLs. Finish active runs first and avoid switching while any evaluation orders are open.

## 3. Verify after deploying

Replace the two example origins. These PowerShell checks avoid printing actor tokens.

```powershell
$api = "https://tomato-live-api.onrender.com"
$site = "https://tomato-live.onrender.com"
Invoke-RestMethod "$api/health/live"
Invoke-RestMethod "$api/health/ready"
(Invoke-WebRequest -UseBasicParsing "$api/docs/").StatusCode
(Invoke-WebRequest -UseBasicParsing "$api/openapi.json").StatusCode
curl.exe -i -X OPTIONS "$api/api/control/demo/session" -H "Origin: $site" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: content-type,x-tomato-demo,x-demo-session"
```

Expect live and ready true, HTTP 200 for docs and schema, and a preflight response allowing the exact site origin. In competition only, create a tiny synthetic cohort once.

```powershell
$body = @{ riders=1; restaurants=1; customers=1; near=@{lat=28.6139;lng=77.209}; rider_capacity=2 } | ConvertTo-Json
$actors = Invoke-RestMethod "$api/api/eval/actors" -Method Post -ContentType application/json -Body $body
$actors.riders.Count
Remove-Variable actors
```

Expect one rider. In portfolio the public actor route returns 404. Open the site, run the defaults, confirm map movement, paid orders and deliveries, then run Tracking and ask AI Support about a selected order. Check session isolation in a second browser profile. The hosted throttling card checks a single API. Use the original local control stack to test two servers.

For proxy verification use an **owned** order created via the README API flow. Keep the customer JWT in memory. Read the stream while updating the assigned rider's location from a separate client.

```powershell
"Authorization: Bearer $customerToken" | curl.exe -N -H "@-" -H "Accept: text/event-stream" "$api/api/orders/$orderId/track"
```

Expect a snapshot, incremental events, heartbeats and a changing ETA. Reconnect using the last event ID. Test a different customer's token for HTTP 403. Verify through the deployed HTTPS proxy before claiming hosted SSE support.

### If something fails

- **Cold start or temporary 502/503** — allow startup, migration and the first heartbeat. Retry readiness after a minute. No queue processing happens while asleep. Render probes need a response within five seconds. Check CPU and logs if the service restarts repeatedly.
- **403 or blocked preflight** — compare the two actual origins, including HTTPS. Check mode. Never allow arbitrary origins to fix this. A 401 after Redis loss requires a fresh demo session. A 409 means a run or stale lease is active. A 429 indicates a rate or daily limit.
- **Migration error** — check database expiry, region, credentials, TLS and DIRECT_URL. Inspect migration history privately. Do not reset production or run development migration commands.
- **Queue stalls or memory errors** — inspect readiness, worker logs and Key Value usage. Avoid additional runs, check failed jobs and unpublished outbox rows. Never flush shared storage. Rider locations require fresh pings after Redis loss. A crashed simulation can leave pending work and a lease for up to 30 minutes. Review before retrying.
- **Budget pressure** — stop Tomato workload generation before other projects are impacted. Do not upgrade. Monitor database size, particularly event, outbox and test actor growth. The application retains order records. A free service cannot promise continuous uptime.

## 4. Move PostgreSQL safely before expiry

Creation on December 24, 2026 would put 30-day expiry around January 23, 2027. Follow the dashboard timestamp, schedule the move several days early and take private backups before evaluation ends. Expired databases are inaccessible on the free plan. The grace period is not a free recovery window.

[Neon Free](https://neon.com/pricing) lists 100 CU-hours per project each month and 1 GB storage. Check current quotas, no-card eligibility and available size before committing to a move. At 0.25 CU, 100 CU-hours buys at most 400 active hours. A continuously awake month at that size needs about 180–186 CU-hours. Health probes, outbox polling and reconciliation can keep Postgres awake whenever the web container runs. Allow it to sleep. Avoid synthetic traffic. External database traffic can also consume Render bandwidth.

1. After evaluation, choose an empty free Neon database near the API. Use a compatible PostgreSQL major version. Save the [direct and pooled strings](https://neon.com/docs/connect/connect-from-any-app) privately, keeping TLS parameters including `sslmode=require`. Test a restore first. Use a pg_dump client at least as new as the source and compatible with the target.
2. Stop new runs, wait for active orders, pending offers, outbox and delayed jobs to drain, then suspend **only** the Tomato web service. Verify no writers remain. Leave the site and Key Value intact. If external access is necessary for export, temporarily allow only your current public IP with a /32 entry. Use the external TLS Postgres host. Never use a public allow-all rule.
3. In a private directory outside the repository, configure PostgreSQL client service entries `tomato_old` and `tomato_new` with the direct endpoints and TLS, using a protected password file. On Windows use the PostgreSQL client service file and pgpass.conf under %APPDATA%\postgresql. Keep passwords out of command history. Run each step only after the last succeeded.

```powershell
pg_dump --dbname=service=tomato_old --format=custom --no-owner --no-acl --file=tomato.dump
if ($LASTEXITCODE) { throw "Export failed" }
pg_restore --list tomato.dump | Select-Object -First 15
pg_restore --dbname=service=tomato_new --no-owner --no-acl --single-transaction --exit-on-error tomato.dump
if ($LASTEXITCODE) { throw "Restore failed" }
foreach ($db in "tomato_old","tomato_new") {
  psql "service=$db" -X -v ON_ERROR_STOP=1 -c "SELECT status,count(*),sum(total) FROM orders GROUP BY status ORDER BY status" -c "SELECT count(*) FROM assignments" -c "SELECT count(*) FROM order_events" -c "SELECT migration_name,finished_at FROM _prisma_migrations ORDER BY migration_name"
}
```

4. Compare all application table counts, constraints, key totals, event history and migration checksums. Retain the encrypted backup and the untouched source. Remove the temporary source allowlist entry immediately. If verification fails, keep the old URL and resume the original service while still within its lifetime.
5. Set DATABASE_URL to the new pooled TLS URL and DIRECT_URL to the direct TLS URL. Resume the same web service in portfolio mode. Confirm migrations, readiness, a known record, a new delivery, tracking and support. Keep the site and VITE_API_BASE_URL unchanged.
6. Before admitting traffic, roll back to the old database if necessary. Once writes resume, freeze and reconcile the new writes before any rollback. Never silently discard them. Monitor compute, storage, bandwidth and free credits monthly. No migration or service creation was performed by this guide.
