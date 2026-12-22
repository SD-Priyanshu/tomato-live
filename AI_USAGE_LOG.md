# AI usage log

## 2026-12-21

- **Prompt/task:** Implement the Tomato Live backend from `PROJECT_SPEC.md`, including the exact evaluator API, transactional dispatch, payment webhook, SSE, support tools, bonus features, tests, and deployment assets.
- **AI-assisted changes:** Created the TypeScript/Express modular monolith, Prisma models and SQL migration, Redis/BullMQ workflows, rate limiting, admin/support modules, docs, CI, Docker configuration, tests and scripts. No external code-generation service or remote deployment was used.
- **Review and corrections:** The implementation was iterated against TypeScript compilation, ESLint, Prisma validation (environment-dependent), and focused unit tests. Concurrency and real database behavior still require running the integration suite against PostgreSQL and Redis.
- **Actual checks recorded:** `npm run build` passed; `npm run lint` passed; `npm test` passed 4 routing unit tests. PostgreSQL/Redis integration tests, k6, Docker build, and a live LLM tool-call were not verified in this environment.
- **Human review:** No human code review is recorded in this log.
