# AI usage log

## 2026-12-21

- **Prompt/task:** Implement the Tomato Live backend from `PROJECT_SPEC.md`, including the exact evaluator API, transactional dispatch, payment webhook, SSE, support tools, bonus features, tests, and deployment assets.
- **AI-assisted changes:** Created the TypeScript/Express modular monolith, Prisma models and SQL migration, Redis/BullMQ workflows, rate limiting, admin/support modules, docs, CI, Docker configuration, tests and scripts. No external code-generation service or remote deployment was used.
- **Review and corrections:** The implementation was iterated against TypeScript compilation, ESLint, Prisma validation (environment-dependent), and focused unit tests. Concurrency and real database behavior still require running the integration suite against PostgreSQL and Redis.
- **Actual checks recorded:** `npm run build` passed; `npm run lint` passed; `npm test` passed 4 routing unit tests. PostgreSQL/Redis integration tests, k6, Docker build, and a live LLM tool-call were not verified in this environment.
- **Human review:** No human code review is recorded in this log.

## 2026-12-22

Codex implemented the requested regression fixes after independent review. Work covered Docker readiness, evaluator compatibility, grounded support, dispatch, route ETA, simulator, frontend tracking and CI. Tests included five unit cases, fifteen passing integration cases, four-role Edge automation, SIGKILL recovery, two API replicas and 200/300-order runs. The live-model test was skipped because credentials were absent. The clean Windows build passed after a local Prisma DLL lock. See TEST_RESULTS.md for scope. No human approval of code quality, Git commit or remote release is implied.


## 2026-12-22 - Dispatch Control Center

Codex reviewed the supplied brief, specification and regression reports, extracted the CLI runner, implemented bounded management routes and a React/Leaflet dashboard, and exercised real HTTP workflows with Docker, PostgreSQL, Redis and headless Edge. The initial late-offer exercise identified a missing timeout record in the acceptance transaction. The correction and targeted retry passed. No public deployment, history manipulation or live model call was performed. See FRONTEND_STATUS.md and TEST_RESULTS.md for measurements, remaining limits and verification scope. No human review is asserted.

## 2026-12-22 | Simulation-first interface

Codex simplified navigation, isolated the legacy workspaces, added bounded local demo sessions and exercised the actual simulator through Edge. See TEST_RESULTS.md for the full and quick browser checks. AI Support used deterministic fallback.

## 2026-12-23 | AI Support and pre-deployment verification

Codex reviewed PROBLEM_STATEMENT.md, the reorganized repository and the simplified dashboard. Earlier support work added the opt-in inference guard, worker credential isolation, grounded payment and location replies, request timeouts and offline regressions. The final audit corrected evaluator configuration inheritance, service restarts, OpenAPI path parameters and Redis GEO bounds. Local testing included two isolated Docker projects, moving-rider workloads, real browser scenarios, synthetic payments, worker interruption and recovery. See [the audit](PRE_DEPLOYMENT_AUDIT.md) for measurements and limitations. External inference remained disabled. There was no deployment, commit, push or independent human sign-off.

## 2026-12-24 | AWS deployment preparation

Retrospective entry based on commits 146575a, ded0ce4 and e9b7c75. The work added separate AWS evaluator and demo services, documented a two-core rehearsal with concurrent demo traffic, and corrected map tiles and simulation limits. The repository records these changes but does not identify which individual deployment steps used AI assistance. No prompt transcript or manual sign-off is inferred.

## 2026-12-25 | Production verification

Retrospective entry based on e76d397 and [AWS_TEST_RESULTS.md](AWS_TEST_RESULTS.md). The changes added the HTTPS verifier and recorded production results for e9b7c75. The 200- and 300-order runs completed in 89.213 and 90.043 seconds. The separate HTTPS workflow passed 19 checks using grounded fallback. These are historical measurements. The extent of AI assistance during the original production run is undocumented.

## 2026-12-26 | Independent audit and submission fixes

Codex reviewed the competition brief, source, tests, Git history, public health and documentation. The audit identified a failing lint step, four public commit dates, incomplete OpenAPI schemas and missing deterministic tool execution. An isolated baseline delivered 300 orders in 89.741 seconds.

At the user's request Codex scoped Node globals to the verifier, shared named read-only handlers between deterministic routing and the optional provider, expanded OpenAPI documentation, added authorization, schema, race, handoff, replay and frontend checks, and revised the submission documentation. A fresh isolated local benchmark delivered 300 orders with 100 moving riders in 90.141 seconds with no observed duplicates, capacity violations or workflow errors. External inference stayed disabled and remains unverified. Provider tests used mocks. No production writes, deployment, commit or push were performed during this work.

## 2026-12-26 | Post-deployment documentation review

After the fixes were published as c9f0b8c, the deployment owner supplied the [AWS verification results](AWS_TEST_RESULTS.md), including the 12-order simulation, browser checks, route and throttling scenarios, and 19/19 public verifier checks. Codex updated the submission documentation, reconciled the earlier audit with those results, and checked public GitHub metadata, CI status, documentation links and health responses. This review did not deploy code or repeat production mutations. The repeated-click concern remains unresolved. Deterministic support passed live in fallback mode. External inference stayed disabled and unverified.
