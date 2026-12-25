# Tomato Live on one Ubuntu EC2 instance

This is a manual deployment. No AWS credentials, IAM role or cloud automation are needed by the application. **Check pricing and your available credits first.** An 8 GB EC2 instance, EBS storage, public IPv4, snapshots, DNS and data transfer may cost money. If your budget is still ₹0, stop unless you have verified coverage. Stopping compute can leave billable resources.

## 1. Server and network

- Use an existing or separately approved Ubuntu Server 24.04 LTS x86-64 host. The candidate is m7i-flex.large with 2 vCPUs and 8 GiB RAM. Check the Flex limitations and local evidence in section 5 before relying on the two-minute target. Use 40 GB encrypted gp3 storage if available, 30 GB minimum with frequent space checks. Keep Docker data on persistent EBS.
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

### AWS production results, 25 December 2026

On the Mumbai m7i-flex.large running `e9b7c75`, PostgreSQL confirmed 510 internal deliveries across three runs. The 200- and 300-order workloads finished in 89.213 and 90.043 seconds. Each 125-second script runtime includes the fixed 40-second completion window. The separate [public HTTPS verifier](backend/scripts/verify-production.mjs) passed 19 checks including live SSE, grounded support fallback and one further delivery. Live external LLM inference remains unverified.

See [AWS test results](AWS_TEST_RESULTS.md) for all three commands, the PostgreSQL timing query, external PowerShell check and host snapshots. The historical local rehearsals below have separate measurements and limitations.

### Internal benchmark commands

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

### Earlier four-CPU local Linux-container verification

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

This local rehearsal left real EC2 scheduling, EBS behavior, Ubuntu boot, public DNS, real certificate issuance/renewal, external evaluator traffic and a full Redis disaster restore unverified.

### m7i-flex.large and the local two-CPU test

[AWS's M7i specifications](https://aws.amazon.com/ec2/instance-types/m7i/) list 2 vCPUs, 8 GiB and a 40% performance baseline per vCPU for m7i-flex.large. AWS describes access to full CPU performance for a majority of the time. A busy two-minute window can have less compute available than two continuously available logical CPUs. The baseline corresponds to roughly 0.8 full-vCPU equivalents across both vCPUs as a planning reference. It is neither a hard ceiling nor a way to convert this local timing into an EC2 prediction.

[EC2 Free Tier eligibility](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html) lists m7i-flex.large. Verify your specific account, eligible AMI, remaining credits, plan expiration and total costs before launch. The credit-based Free plan ends at six months or credit exhaustion, whichever comes first. No account or billing information was checked.

**Reproduction.** Use a fresh test project with its own secrets, volumes, TLS directory and unused loopback bindings. Keep the three Compose files in their original order. On a larger test machine, add one temporary file last with the following contents. This restricts the whole deployment to the same logical CPU pair, including the simulator executed inside api. The existing demo CPU and memory ceilings remain in force.

```yaml
services:
  api: &pair {cpuset: "0-1"}
  worker: *pair
  postgres: *pair
  redis: *pair
  web: *pair
  migrate: *pair
  demo-api: *pair
  demo-worker: *pair
  demo-db: *pair
  demo-redis: *pair
  demo-migrate: *pair
```

Use this same project and file list for startup and both exec commands above. Verify HostConfig.CpusetCpus on all eleven containers and health on the nine running services. Start the default public demo in a fresh browser about 18 seconds into **each** workload. The demo uses six moving riders, 12 orders and 24 seconds of configured injection. Wait for completion and ask AI Support about one delivered order. Leave both environments running between workloads.

**Measurement method, 24 December 2026.** This was Docker Desktop running Linux containers on a local machine. The engine reported 8,178,028,544 bytes (7.62 GiB) total shared with existing projects. The browser and host instrumentation ran outside the CPU pair. The pinned containers included Nginx, both APIs, both workers, both PostgreSQL and Redis instances, and the benchmark client inside the evaluator API. The two one-shot migrations were also pinned. The original demo limits remained enabled.

Both runs used 100 moving riders, 20 customers, five restaurants, capacity two, seed 20261221, 85 seconds of scheduled injection and the full 40-second drain. Different latitudes isolated the cohorts. The simulator used the existing authenticated API workflow including signed payment, order transitions, location updates, offer acceptance, delivery and an SSE sample. The browser exercised HTTPS through Nginx with a local test certificate. The evaluator client ran over loopback. No deadlines, API contracts or workload sizes changed.

Timing covers the earliest order creation through the latest persisted STATUS_DELIVERED event. Dispatch latency is the first offer timestamp minus STATUS_READY for each order, with discrete nearest-rank percentiles. Failed counts are retained jobs in both BullMQ failed sets after each run. The simulator checks capacity and counters at completion. A separate SQL check counts simultaneous reserved or occupied slots from accepted offer creation through assignment release, counting releases first at equal timestamps.

Resource samples use cgroup v1 cpuacct.usage deltas and memory.usage_in_bytes across the nine running containers about every two seconds. One CPU equivalent means one full logical CPU over the interval. Percentages use both CPUs as 100%. Full-run averages include the drain. Memory includes charged file cache. Peak figures are the largest simultaneous samples and can miss shorter spikes. Host OS, browser, Docker daemon and other projects are excluded from these totals.

| Local test, two shared logical CPUs | 200 orders | 300 orders |
|---|---:|---:|
| First creation to last delivery (SQL) | 89.016 s | 89.192 s |
| Time remaining against 120 s | 30.984 s | 30.808 s |
| Injection through READY | 84.638 s | 84.754 s |
| Simulator elapsed including drain | 125 s | 125 s |
| Dispatch p50 / p95 / p99 (ms) | 164 / 263 / 276 | 161 / 261 / 279 |
| Paid / assigned / delivered within 120 s | 200 / 200 / 200 | 300 / 300 / 300 |
| Duplicate assignments / capacity violations / counter mismatches | 0 / 0 / 0 | 0 / 0 / 0 |
| Peak occupied or reserved slots per rider | 2 | 2 |
| Failed dispatch jobs / failed expiry jobs | 0 / 0 | 0 / 0 |
| Pending orders / expired offers / workflow errors | 0 / 0 / 0 | 0 / 0 / 0 |
| Evaluator SSE deliveries sampled | 1 of 1 | 1 of 1 |
| Full-run mean CPU equivalents (% of pair) | 0.446 (22.3%) | 0.501 (25.1%) |
| Mean CPU equivalents while browser demo ran | 0.577 | 0.706 |
| Peak two-second CPU equivalents (% of pair) | 0.922 (46.1%) | 1.420 (71.0%) |
| Mean / peak sampled memory (MiB) | 536.4 / 574.5 | 607.0 / 637.0 |
| Public demo delivered / requested | 12 / 12 | 12 / 12 |
| Demo first creation to last delivery | 26.572 s | 26.864 s |
| Demo dispatch p95 | 1,022 ms | 491 ms |

There were 64 resource samples per service per run. Both simulator processes exited successfully. Each browser demo ran from roughly second 19 through second 47, received seven stream events and returned a grounded fallback answer for a delivered order. SQL found 500 accepted offers, 500 releases, no remaining active or reserved counters and 24 separately stored demo deliveries. No container restarted or was OOM-killed.

**Local decision, 24 December 2026.** Both local workloads passed without application tuning. Proceed to a controlled m7i-flex.large trial only after confirming plan coverage. The 300-order sample reached 1.42 local CPU equivalents, above the 0.8 baseline planning reference. A single run at each size cannot establish sustained Flex performance. Repeat both workloads on the candidate host with a concurrent demo, observe CPU and EBS behavior over multiple runs, and verify public HTTPS and authenticated SSE before claiming competition readiness on EC2.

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
