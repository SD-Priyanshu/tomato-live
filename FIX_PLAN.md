# Release plan after regression

## P0 - external evaluation

- Deploy the isolated evaluator profile behind public HTTPS. Confirm /docs, generated actors, signed webhook, real worker and SSE in an incognito session. Local production-mode rehearsal passed. The standard development stack deliberately leaves the hook off.
- Check public visibility, creation time and commit distribution with the organizer rules. One local commit was visible. Preserve genuine history. Keep secrets in the deployment environment. Use the published test signing value only in evaluation.

## P1 - mandatory proof

- Configure the provider as documented in README.md. Run the opt-in integration test with a synthetic order and verify mode llm on the target deployment. The fallback and mocked model passed. Provider access remains unverified.
- Monitor connection pools and queue lag in the hosted environment. Test loss of a running job between transaction commit and acknowledgment before claiming that specific failure mode.

## Implemented and exercised

- P0 evaluator override, private storage ports, exact default actors, opt-in menu fixtures, Swagger 200 and parser 400/413.
- P1 scoped model tools, validated provider answer, deterministic fallback, assignment grace, transactional race tests, crash recovery and moving SSE.
- P2 route-aware ETA, two-order capacity tests, fresh geographical supply, bounded surge penalty, admin evidence, distributed rate recovery, all-moving mode and per-run metrics.
- P3 browser list synchronization, frontend CI build and release documentation.

## Further improvements

Measure high-density scoring cost beyond the tested pool. Consider time-smoothed geographical demand history and persistent decision history. Test long-running browser reconnects and hosted map tiles. Review dependency advisories before public use.
