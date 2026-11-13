# Action Plan v0.8.2 — concurrency, QA and coverage

## Worker profiles

Run from `App/` after `npm ci --no-fund --ignore-scripts`:

| Area | Normal mode | Low-memory mode |
| --- | --- | --- |
| Vitest workspaces (config/core/i18n/API/web) | Up to 8 workers per workspace | Up to 2 workers per workspace |
| Native `node --test` runner | At most 8 test-file processes | At most 2 test-file processes |
| `qa:real` / browser and real PostgreSQL/S3/SMTP | 1 Vitest worker (intentional) | 1 Vitest worker |
| Docker build-stage full test gates | 8 maximum per workspace | 2 maximum per workspace |
| Frontend & API production services | Unchanged | Unchanged |

The root test script invokes workspaces sequentially. The cap is per Vitest process, not a guaranteed global memory allowance. PostgreSQL, S3, Chromium, Vite and Node runtime use additional memory. The normal limit is a ceiling, not a recommendation to execute eight independent full Docker QA stacks. The 1-worker real-infrastructure runner must not be made parallel until its shared resources are independently provisioned for each test file.

Commands:

```bash
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:smoke:final

# The same checks, lower concurrency; nothing is skipped:
npm run test:low-ram
npm run coverage:low-ram
npm run qa:coverage:evidence
npm run qa:docker:low-ram
npm run qa:smoke:final:low-ram

# Choose an explicit limit from 1 to 8 (Linux host):
AP_TEST_MAX_WORKERS=4 npm test
```

`npm run qa:prove-build-gates:low-ram` propagates the low-memory profile into both mutation-test Docker builds. `npm run build:low-ram` is provided for consistency, although `npm run build` already builds the web and API sequentially. For a manual Compose production build with only two testing workers, configure `build.args.AP_TEST_MAX_WORKERS=2` on the `api` and `web` services in a local Compose override; it must not be forwarded to the running service. Or invoke the Dockerfiles directly with `docker build --build-arg AP_TEST_MAX_WORKERS=2 -f api/Dockerfile .` and its web equivalent.

## Coverage and limits of the evidence

The following is the **previous** baseline contained in the received test log. It has not been remeasured after adding new tests. Numbers refer to instrumented source, not end-to-end user acceptance.

| Workspace | Lines | Functions | Branches |
| --- | ---: | ---: | ---: |
| shared/config | 100 % | 100 % | 100 % |
| shared/core | 84.62 % | 85.09 % | 67.83 % |
| shared/i18n | 82.14 % | 78.57 % | 76.66 % |
| api | 82.80 % | 81.75 % | 68.18 % |
| web | 18.52 % | 11.53 % | 15.83 % |

The enforced floors in `qa/coverage-thresholds.json` now follow this measured baseline with modest tolerance; **they are not adequacy targets**. Test improvements added in this revision include checks for: all Mermaid shapes, link types, escaping and classes; viewport culling boundaries; SVG shape paths; diagram transitions, cancellation, track and lane interpolation; Canvas availability, route marks, pulsing, drawing, path caching and frame scheduling; fallback/cached text measurement; image decoding and WebP normalization size limits, cleanup and safe fallbacks; live-region accessibility announcements; and a full Chromium gateway authentication sequence across two distinct accounts (user/admin/user/admin). They are intended to increase the exercised code, especially in `web`, without changing application behavior.

Still missing: end-to-end React component interactions for the majority of user journeys, real browser viewport and PWA acceptance on physical devices, complete backup restore, and high-memory full-scale parsing. Add tests for those workflows before claiming broad production acceptance. `QA_FULL_SCALE=1` and `QA_ULTRA_SCALE=1` remain opt-in; they have substantial resource requirements and are not silently enabled by the 8-worker profile.

The source distribution omits prior generated `dist/`, `coverage/` and `reports/` trees to prevent stale builds or coverage results from being mistaken for current ones. Running the build and coverage commands recreates them. Existing development checkouts may retain old artifacts until rebuilt. Regenerate them after the new test runs. A pass on `npm run coverage` plus `npm run qa:coverage:evidence` is required for current metrics.

## Verifications required after dependency installation

```bash
npm ci --no-audit --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:smoke:final
```

Run the full pipeline twice to expose data races introduced by increased parallelism; compare with `npm run test:low-ram`. If parallel execution fails but the lower-concurrency suite passes, investigate shared test fixtures, memory pressure and race conditions rather than weakening assertions or disabling tests.
