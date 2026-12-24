# Tomato Live on one Ubuntu EC2 instance

This is a manual deployment. No AWS credentials, IAM role or cloud automation are needed by the application. **Check pricing and your available credits first.** An 8 GB EC2 instance, EBS storage, public IPv4, snapshots, DNS and data transfer may cost money. If your budget is still ₹0, stop unless you have verified coverage. Stopping compute can leave billable resources.

## 1. Server and network

- Use an existing or separately approved Ubuntu Server 24.04 LTS x86-64 host. Allow 2–4 vCPUs and 8 GB RAM. Prefer four sustained vCPUs for evaluation. Monitor CPU credits on burstable instances. Use 40 GB encrypted gp3 storage if available, 30 GB minimum with frequent space checks. Keep Docker data on persistent EBS.
- Point a domain you control at the server's public IPv4 with an A record. Remove stale AAAA records unless IPv6 is configured end to end. Check the address after every EC2 stop/start. A stable address can cost money.
- In the [EC2 security group](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/security-group-rules-reference.html), allow TCP 443 and 80 from the internet. HTTP serves certificate challenges and otherwise redirects to HTTPS. Restrict TCP 22 to your current admin IP /32 or use an existing secure management channel. Use SSH keys and require IMDSv2. Leave PostgreSQL 5432, Redis 6379, API 3000, worker 3001 and development ports closed. Docker port publishing can bypass host firewall rules.
- Allow outbound DNS, HTTPS, package updates and time synchronization. Check `timedatectl status` for a synchronized clock. The payment signature depends on Unix seconds.

## 2. What runs

```text
Internet -> web (Nginx, TLS, React)
               |-- /api/control/demo/* -> demo-api -> demo-db + demo-redis <- demo-worker
               |-- /api/*, /docs, /openapi.json, /health/* -> api -> postgres + redis <- worker
```

The wrapper uses compose.yaml, then compose.eval.yaml, then compose.aws.yaml in the fixed project tomato-ec2. The final override replaces development database passwords, publishes only the web ports, mounts TLS and adds the bounded demo. Both workloads use the existing backend Dockerfile, separate API and asynchronous worker containers, a one-shot Prisma migration, PostgreSQL 17 and Redis 7 with AOF and noeviction. Four named volumes retain data. Each worker probe is reachable on its own private network. Neither data network has internet routing. Only web joins the edge network.

The second set of services keeps public sessions, test actors, dispatch, secrets and queues separate from evaluation. CPU and disk still share the VM. The demo has CPU and memory caps, one concurrent run, four starts/minute per client with token refill, 40 starts per UTC day, at most 20 orders, 10 riders, 10 customers, four restaurants and 90 seconds of injection. Sessions use a random per-tab credential and a sliding one-hour Redis expiry. In-memory reports disappear after API restart. External inference and the development mock-payment endpoint are disabled. The public evaluator hook creates synthetic actors. Never store real credentials or customer information in the test app.

## 3. Install on the server

Connect with your SSH client. Install Docker Engine from [Docker's official Ubuntu apt instructions](https://docs.docker.com/engine/install/ubuntu/), including Buildx and the Compose plugin. Use Compose 2.24.4 or newer for !override and !reset. The following commands assume a clean host and a reviewed checkout in /opt/tomato. Transfer the reviewed source including new deployment files without .env files, local certificates, build output, node_modules, logs or credentials. Keep the deployment tree writable only by trusted administrators. Running Compose with sudo grants root privileges to code in that tree.

```bash
sudo apt update
sudo apt install -y openssl certbot curl
sudo systemctl enable --now docker
sudo docker compose version
cd /opt/tomato
sudo install -d -m 700 /etc/tomato /etc/tomato/tls /var/backups/tomato
sudo install -d -m 755 /var/www/tomato-acme
sudo install -m 600 /dev/null /etc/tomato/production.env  # first installation only
```

### Secrets

Run this once from Bash on the server with shell tracing off. Replace the example domain. Copy the required published Round 2 signing value verbatim from the Payment webhook paragraph of [PROBLEM_STATEMENT.md](PROBLEM_STATEMENT.md) into the hidden prompt. Do not use the demo secret for competition. Never regenerate database passwords against existing volumes without first rotating the corresponding database roles.

```bash
domain=tomato.example.org
read -rsp 'Competition webhook value: ' webhook
echo
(
  set -eu
  test -n "$webhook"
  printf 'EVAL_ORIGIN=https://%s\n' "$domain"
  printf 'EC2_TLS_DIR=/etc/tomato/tls\n'
  printf 'PAYMENT_WEBHOOK_SECRET=%s\n' "$webhook"
  for key in EVAL_JWT_SECRET EC2_DB_PASSWORD EC2_DEMO_DB_PASSWORD EC2_DEMO_JWT EC2_DEMO_PAYMENT; do
    printf '%s=' "$key"
    openssl rand -hex 32
  done
  printf '%s\n' 'JWT_SECRET=${EVAL_JWT_SECRET}'
) | sudo tee /etc/tomato/production.env >/dev/null
unset webhook
sudo sh deploy/aws/compose.sh config --quiet
```

Use only hex for database passwords because Compose inserts them into URLs. Keep the environment file and backups private. Avoid printing full Compose configuration, container environments or bearer tokens. The API receives explicit production variables. Keep rate limits, 30-second offers, 60-second freshness, batching and surge enabled. Leave EC2_HTTP_BIND, EC2_HTTPS_BIND and EC2_ACME_DIR unset for standard production ports and challenge directory.

### HTTPS and automatic renewal

Verify DNS first. Start a temporary HTTP-only challenge server on the unused port 80. Use the same Bash shell with domain set. This step contacts the certificate authority only when you execute it.

```bash
sudo docker run -d --name tomato-acme-bootstrap -p 80:80 \
  -v /var/www/tomato-acme:/usr/share/nginx/html:ro nginx:alpine
sudo certbot certonly --webroot -w /var/www/tomato-acme \
  --cert-name tomato-ec2 -d "$domain"
sudo docker stop tomato-acme-bootstrap
```

Continue only after successful issuance. Copy the certificate pair into a dedicated directory so Nginx never sees keys for other sites. Install a [Certbot deploy hook](https://eff-certbot.readthedocs.io/en/stable/using.html) for successful renewals.

```bash
sudo tee /etc/letsencrypt/renewal-hooks/deploy/tomato-ec2 >/dev/null <<'HOOK'
#!/bin/sh
set -eu
src=/etc/letsencrypt/live/tomato-ec2
[ "${RENEWED_LINEAGE:-$src}" = "$src" ] || exit 0
install -m 644 "$src/fullchain.pem" /etc/tomato/tls/fullchain.pem
install -m 600 "$src/privkey.pem" /etc/tomato/tls/privkey.pem
cd /opt/tomato
if [ -n "$(sh deploy/aws/compose.sh ps --status running -q web)" ]; then
  sh deploy/aws/compose.sh exec -T web nginx -t
  sh deploy/aws/compose.sh exec -T web nginx -s reload
fi
HOOK
sudo chmod 700 /etc/letsencrypt/renewal-hooks/deploy/tomato-ec2
sudo /etc/letsencrypt/renewal-hooks/deploy/tomato-ec2
sudo systemctl enable --now certbot.timer
```

## 4. Start and verify

Define this function again in each new shell. The fixed project name prevents accidentally creating a new set of volumes.

```bash
cd /opt/tomato
tomato() { sudo sh /opt/tomato/deploy/aws/compose.sh "$@"; }
tomato config --quiet
tomato up -d --build --wait --wait-timeout 240
tomato ps -a
tomato exec -T web nginx -t
sudo certbot renew --dry-run
site="https://$domain"
curl -I "http://$domain/docs"
curl -fsS "$site/health/live"
curl -fsS "$site/health/ready"
curl -fsS "$site/openapi.json" -o /dev/null
curl -fsS "$site/docs/" -o /dev/null
```

Expect two migration jobs exited with code 0 and nine running services healthy. Only web should publish ports. A 308 redirect is expected on HTTP. The API readiness probe checks Postgres, Redis, worker heartbeat and live queue consumers. Compose restarts exited long-running containers unless explicitly stopped. A failed health probe alone does not restart a running process. Monitor health, disk, logs and CPU externally. On failure inspect `tomato logs --tail 60 migrate demo-migrate api worker web` privately. Never reset a database to fix migration errors.

Open the HTTPS site in an incognito window. Run the default simulation, inspect the map, open Test Scenarios and ask AI Support about a delivered order. Open another browser profile and verify the first session's reports are absent. Test the evaluator flow using [README](README.md) with this site's origin. The evaluator hook remains POST /api/eval/actors. The frontend's public run endpoints never proxy to that API's demo handler.

POST /api/payments/webhook must use the exact raw JSON bytes. Set X-Signature to `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Never sign a reserialized body. Check valid, replay and invalid signatures privately. Do not seed demo logins. For an active evaluator order, use its owning customer's JWT in memory and observe the stream while moving the assigned rider.

```bash
printf 'Authorization: Bearer %s\n' "$customerToken" | curl -fsSN -H @- \
  -H 'Accept: text/event-stream' "$site/api/orders/$orderId/track"
```

Look for snapshot, location, ETA and heartbeat frames. Another customer should receive 403. Nginx uses HTTP/1.1 upstream, disables buffering, compression and caching and allows a one-hour read timeout. [Proxy directive reference](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

## 5. Reproduce the benchmarks

Run only on an idle, authorized test installation before judging. Each command creates real synthetic records. Use distinct unused latitudes on repeats and let old rider locations expire. Do not run during official traffic. The generator inside the API container shares the VM and calls the same API over loopback. No credentials leave the container. It bypasses public HTTPS, so verify that separately.

```bash
tomato exec -T -e BASE_URL=http://127.0.0.1:3000 -e ORDERS=200 -e RIDERS=100 \
  -e SIM_LAT=32 -e DURATION_SECONDS=85 api node dist/scripts/simulate.js --all-moving

tomato exec -T -e BASE_URL=http://127.0.0.1:3000 -e ORDERS=300 -e RIDERS=100 \
  -e SIM_LAT=34 -e DURATION_SECONDS=85 api node dist/scripts/simulate.js --all-moving

tomato exec -T redis redis-cli zcard bull:tomato-dispatch:failed
tomato exec -T redis redis-cli zcard bull:tomato-offer-expiry:failed
tomato exec -T postgres psql -U tomato -d tomato_live <<'SQL'
SELECT round(r.lat) AS cohort, count(DISTINCT o.id) AS orders,
 count(DISTINCT a.order_id) AS assigned, count(DISTINCT e.order_id) AS delivered,
 max(e.created_at)-min(o.created_at) AS elapsed
FROM orders o JOIN restaurants r ON r.id=o.restaurant_id
LEFT JOIN assignments a ON a.order_id=o.id
LEFT JOIN order_events e ON e.order_id=o.id AND e.event_type='STATUS_DELIVERED'
WHERE round(r.lat) IN (32,34) GROUP BY 1;
SQL
```

Check exit status, delivery counts, errors, duplicate assignments, capacity violations and counter mismatches. The CLI includes a 40-second drain after injection. Compare the actual persisted creation-to-delivery interval with 120 seconds. Keep each run's output separately. The SQL assumes fresh cohorts.

### Local Linux-container verification

Docker Desktop on Windows ran the Linux containers with about 7.6 GiB available to the Docker engine. The two benchmark runs used four shared logical CPUs via Docker cpuset for the application and data services, including the client running inside the API container. Other local projects remained online. The proxy was recreated for the ACME challenge check during the second run and was outside the benchmark path. Test secrets were random. Results describe this machine only.

| 100 moving riders | 200 orders | 300 orders |
|---|---:|---:|
| Injection through READY | 84.611 s | 84.748 s |
| First creation to last delivery, SQL | 88.510 s | 89.426 s |
| CLI elapsed including drain | 125 s | 125 s |
| READY to first offer p50 / p95 / p99, ms | 149 / 255 / 269 | 161 / 260 / 274 |
| Paid / assigned / delivered | 200 / 200 / 200 | 300 / 300 / 300 |
| Duplicate assignments / capacity violations / counter mismatches | 0 / 0 / 0 | 0 / 0 / 0 |
| Workflow errors / expired offers / pending | 0 / 0 / 0 | 0 / 0 / 0 |
| Sampled SSE deliveries | 1/1 | 1/1 |

Both BullMQ failed sets were empty. A separate HTTPS test using a locally trusted test certificate delivered two signed orders and received the sampled SSE delivery through Nginx. Headless Edge completed 12 isolated demo deliveries with seven stream events and a grounded fallback answer. A foreign demo origin returned 403. HTTP redirection, ACME test-file serving, Swagger, OpenAPI and readiness passed. Both migration services exited successfully and nine persistent services became healthy. A stop/start retained all 502 evaluator-side orders and 12 demo orders. A main database dump restored into a separate empty database with 502 orders.

The two-vCPU case, real EC2 CPU credits, EBS behavior, Ubuntu boot, public DNS, real certificate issuance/renewal, external evaluator traffic and a full Redis disaster restore remain unverified.

## 6. Backup, update and shut down

Before upgrades, pause external traffic and finish active runs. Wait for pending offers, active assignments, delayed jobs and unpublished outbox rows to settle. Take regular private backups and retain at least one encrypted copy off the instance. Named volumes survive container replacement but cannot protect against EBS deletion.

```bash
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dest=/var/backups/tomato/$stamp
sudo install -d -m 700 "$dest"
tomato stop web api demo-api
tomato stop worker demo-worker
set -o pipefail
tomato exec -T postgres pg_dump -U tomato -d tomato_live -Fc --no-owner --no-acl | sudo tee "$dest/main.dump" >/dev/null
tomato exec -T demo-db pg_dump -U demo -d demo -Fc --no-owner --no-acl | sudo tee "$dest/demo.dump" >/dev/null
sudo cat "$dest/main.dump" | tomato exec -T postgres pg_restore --list >/dev/null
sudo cat "$dest/demo.dump" | tomato exec -T demo-db pg_restore --list >/dev/null
tomato stop redis demo-redis
for svc in redis demo-redis; do
  sudo docker cp "$(tomato ps --all -q "$svc"):/data" "$dest/$svc"
done
tomato up -d --wait --wait-timeout 240
```

Check every step before proceeding. Protect secrets separately and test pg_restore into empty isolated databases with matching roles. Validate order totals, events and migration history before cutover. For same-host disaster recovery, restore each cold Redis data directory to its matching fresh volume while stopped, preserving ownership. Never replay queues against a different database snapshot. If relying on SQL recovery instead, expect fresh location pings, lost sessions and delayed reconciliation.

For an update, back up first, install the reviewed revision and repeat the build/start command. For a planned shutdown use `tomato stop -t 45`, verify `tomato ps -a`, then stop the VM through your own EC2 console. Resume with `tomato up -d --wait --wait-timeout 240`. Never use down -v, volume pruning or instance termination as a routine stop. Check [EC2 stop/start behavior](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Stop_Start.html), DNS, storage charges, health and HTTPS after restart.

## 7. Return to Render after judging

Follow [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md) for eligibility and workspace quotas. Do not touch Trello Clone. After evaluation, drain both workloads and take final verified backups. Keep the evaluator database archived separately. For the portfolio restore **demo.dump** to an empty compatible PostgreSQL database using a private direct TLS connection and pg_restore --no-owner --no-acl --single-transaction --exit-on-error. Check free storage limits before restoring. Do not merge the two actor databases. Never copy EC2 job queues or signing keys to the portfolio.

Use Render's original Dockerfile.render, a fresh dedicated Key Value instance and the static site. Set HOSTED_MODE=portfolio, ENABLE_EVAL_HOOKS=false and ENABLE_EXTERNAL_LLM=false. Rotate both secrets, configure DATABASE_URL and DIRECT_URL as described in the guide, and verify migrations, readiness, a new simulation, support and HTTPS. The static site needs the Render API origin at build time. To keep a custom domain, configure and verify it on the static site, update CORS_ORIGIN and move DNS after testing. An EC2 public IP cannot be retained as a Render URL. Keep the old application read-only or stopped during cutover. Reconcile any new writes before rollback. Confirm backups and new service health before deciding what to do with AWS resources.
