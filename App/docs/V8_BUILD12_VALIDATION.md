# Build.12 — reproducible QA regression fixes and verification evidence

This build continues from build.11, preserving all existing application source, tests and the Docker Compose deployment. No Docker Swarm configuration was introduced.

## Corrections

1. `qa/run.mjs` builds disposable images before starting gateway readiness polling. This prevents false timeout failures on cold builders. A build error aborts the suite and triggers `down --volumes --remove-orphans`.
2. `qa/browser-e2e.mjs` enables the secure-context override **only for the isolated QA origin** `http://qa-runner:3000`. It verifies `window.isSecureContext` and an actual Service Worker registration via asynchronous WebDriver execution. It also tolerates empty 204 responses when deleting a browser session.
3. New native tests exercise the QA runner with a fake Docker executable: correct build/run/probe/cleanup order and no container startup after failed image build. Additional gates assert that npm test still includes all four workspaces, all native regression families, real integration, final-image smoke and concurrent CI runs.

## Executed checks in this environment

- `npm run test:acceptance:runtime`: **31/31 passed** (previous 26 + 5 new checks).
- SMTP native: **6/6**; avatar native: **7/7**; metrics native: **8/8**; groups native: **19/19**; editor native: **28/28**; backup native: **5/5**. Total **104/104 native tests passed**.
- Documentation links and environment example checks passed.
- TypeScript 5.8 parser read **431 TS/TSX files with 0 syntax diagnostics**. This is a syntax check, **not** a successful project typecheck.
- ZIP integrity verified at packaging time.

## Not executable here; do not claim pass

- `npm ci --offline` lacks the cached `yaml@2.9.1` archive; ordinary npm install cannot complete in this network-restricted runtime.
- `npm run typecheck` fails with missing installed type declaration packages (`@types/node`, `@types/pg`, `@types/react`, etc.). This is an incomplete dependency environment, not evidence of a passing typecheck.
- `npm test` reaches the end of the native checks then fails at the first Vitest workspace because `vitest` is not installed. The core/i18n/API/web Vitest results cannot be asserted.
- Docker, live PostgreSQL, S3, Mailpit, Selenium, real gateway, full coverage and extreme-scale import acceptance were not run: Docker Engine is unavailable.

## User-side acceptance commands (from `App/`)

```sh
npm ci --no-audit --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run qa:smoke:final
```

`qa:smoke:final` requires the independently built `action-plan-api:qa` and `action-plan-web:qa` images, as in `.github/workflows/quality.yml`.

**Scope caveat:** `docs/V8_TEST_1_3_MATRIX.csv` still contains unimplemented and conditional acceptance criteria. The changes above improve reliability of the existing runner, not proof that all 124 acceptance criteria have been satisfied. In particular, real million-node imports and all physical browser/host tests remain unverified.
