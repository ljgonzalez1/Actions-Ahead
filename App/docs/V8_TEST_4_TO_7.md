# V8 — expanded domain test matrix (sections 4–7)

This build extends **tests only** (plus the `npm test` command). It does not introduce new recurrence, server scheduler, or offline PWA behavior. No previous suites were removed.

## Executed tests

The new native suite is `npm run test:domain:runtime`. It calls the production blocking evaluator, series compiler, date resolver, quantity/money engine and offline time gate. It includes 13 new Node tests. No external test services or mock date implementations are necessary. Existing native suites still run.

**Execution in this container:** 13/13 new tests, and all pre-existing native families (110 tests) passed. `npm run check:docs` passed.

## Added, but not executed here

- `shared/core/test/domain-matrix-v8.test.ts`: series expansion, stable IDs, independent occurrences, workday expressions, corrected completion dates, cycle-safe resolution, wait expiration and idempotent reevaluation.
- `web/test/offline-progress.test.ts`: account-switch isolation, foreign-plan anchor fencing, backwards server clocks, and FIFO integrity while a committed receipt is uncertain.
- `api/test/real-infrastructure.test.ts`: opt-in **real PostgreSQL** XOR contention between two independently constructed API services. This runs only with `QA_REAL_INFRA=isolated-action-plan-qa-v1`, within the disposable Compose environment. Its existence does not establish a pass.

The project retains existing API unit tests for competing XOR acquisition and money reservations, web slider checks and native regressions. The integration and UI acceptance criteria in the CSV are not marked as complete unless their conditions have actually been demonstrated.

## Limitations and unverified acceptance

A Node-level evaluation at 05:00 proves only the pure date evaluator: **it does not prove** the scheduler processes a deadline when the PWA is closed. Repetition (`repeat`) expands a finite set of occurrences with stable UIDs; editing a single exception and rescheduling the entire series are **not demonstrated**. A numeric six-hour gate does **not prove** secure anchoring across accounts, devices, server epochs or altered local clocks. Directly calling `collectBlocking` does not prove keyboard navigation or real-time UI updates.

Still requiring real services and/or browsers: two-replica failover/restart, timeouts, no-double-occupancy under process restart, full offline cold start and cache eviction, portal captive detection, session changes, damaged IndexedDB, schema/epoch incompatibility, mobile installed-PWA reopening, and visual smoke for diagram/board/calendar. These are tracked as pending in `V8_TEST_4_TO_7_MATRIX.csv`, not skipped as successes.

## Commands

```bash
npm ci --no-audit --no-fund --ignore-scripts
npm run typecheck
npm run test:domain:runtime
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

The full Vitest, typecheck, Docker and browser commands were **not** executed here because the npm registry dependencies are not installed and no Docker engine is available in this container. Do not treat the new Vitest or real-infrastructure test cases as proven passing until these commands complete on a configured host. Optional high-load suites remain opt-in.
