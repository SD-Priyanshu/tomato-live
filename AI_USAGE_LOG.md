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
