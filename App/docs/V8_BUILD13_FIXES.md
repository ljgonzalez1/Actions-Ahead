# V8 build.13 — build and QA fixes

This build continues **build.12**. All existing features and test suites are retained. No Docker Swarm or deployment changes are introduced.

## Reported regressions and changes

| Log symptom | Change | Verification available here |
| --- | --- | --- |
| `TS2345` in `Kanban.tsx` | The persisted filter now has the precise `EventStatus | 'all'` type. A checked type guard validates browser selection values and local storage. Former display-only statuses no longer masquerade as valid filters. | New `web/test/kanban-device.test.ts` coverage, TypeScript parser; **full tsc requires npm dependencies**. |
| `ENOENT ../.github/workflows/quality.yml` | Added `App/qa/quality-workflow.yml`, a portable copy of the actual repository-root action. Native tests read the portable copy when only `App/` is present, and demand byte-for-byte equality with the installed action when both exist. | Native QA tests. |
| Literal NUL silently accepted by `parseYaml` | Reject literal U+0000 with 1-based line and column **before** parsing, and reject it in `readPlanText` **before** the existing text sanitizer removes controls. Other historical text cleanup remains unchanged. | Extended adversarial Vitest tests; full Vitest execution requires npm. |
| Mismatched multipart format reported only as `format-unsupported` | Preflight checks the formats of all parsed parts before independently rejecting unsupported formats, adding a `part-conflict` with the other filename and source location. | Extended adversarial Vitest tests; full Vitest execution requires npm. |
| `qa:docker` refused when `DATABASE_URL`, `S3_ENDPOINT`, or `COMPOSE_PROJECT_NAME` were in the operator's shell | Discard deployment variables instead of forwarding them to child Docker processes. Keep randomized `--project-name`, `/dev/null` env file, and local-daemon-only check. Pass the sanitized env even to the `docker --version` probe. | Native mocked-Docker regressions, including environment leakage checks. |
| `qa:prove-build-gates` returned false negatives on injected test failures | First build an unmodified **test** stage for each Dockerfile without cache. If it fails, report that baseline failure and do not claim successful mutation testing. Otherwise, inject each failure separately, restore the original file and demand the expected error marker. | Mocked-Docker negative-baseline test. **Real Docker builds pending**. |
| `qa:smoke:final` failed on missing `action-plan-api:qa` | Default invocation builds **both** gated `app` images from the current checkout before inspecting them. `--use-existing` is an explicit CI optimization after both images were built in earlier steps. | Mocked-Docker ordering tests. **Real image health checks pending**. |
| Coverage evidence reports missing | Improved the diagnostic. Missing reports must **not** be fabricated: `npm run coverage` must succeed in every workspace before running the evidence summarizer. | Native fail-closed check; actual coverage pending. |

The Vite notice about the non-module `theme-init.js` is a warning, **not** a failed build. Its synchronous execution is intentional to apply theme settings before the application renders.

## Validated in the available environment

- `npm run test:acceptance:runtime`: **35/35** passed (includes portable workflow checks, mocked Docker, sanitized environment, build-gate and smoke ordering).
- `npm run test:smtp:runtime`: **6/6** passed.
- `npm run test:avatar:runtime`: **7/7** passed.
- `npm run test:metrics:runtime`: **8/8** passed.
- `npm run test:groups:runtime`: **19/19** passed.
- `npm run test:editor:runtime`: **28/28** passed, counting both Node test commands.
- `npm run test:backup`: **5/5** passed.
- `npm run check:docs`: passed.

Total: **108/108** executable native tests. These do not substitute for TypeScript semantic checking, Vitest, real Docker integration, browser QA, measured coverage or full image builds; those are **not verified here**. The npm dependency cache in this environment lacks `yaml@2.9.1`, and no Docker engine is available.

## Operator validation

Run in `App/`:

```bash
npm ci --no-audit --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

Do not run the coverage evidence collector immediately after a failed coverage command: missing summaries are the correct result of the earlier failure.

The QA suite uses its **own disposable network, PostgreSQL, S3, SMTP and Chrome**. Never substitute production endpoints. The runner now discards inherited application endpoint variables, while still rejecting an unsafe remote Docker daemon.

### GitHub Actions location

GitHub requires the action at **repository root**: `.github/workflows/quality.yml`. The distributable ZIP includes that file and a byte-identical portable copy in `App/qa/quality-workflow.yml`. If only `App/` was copied into an existing checkout and the repository-root action is missing, copy the portable file to the repository root:

```bash
mkdir -p ../.github/workflows
cp qa/quality-workflow.yml ../.github/workflows/quality.yml
```

A local native test that passes with the portable action is **not proof** that GitHub Actions is already installed in the repository.

## Remaining acceptance boundaries

- Full `npm run typecheck`, all four Vitest workspaces, coverage and physical 64/128 MiB uploads require a provisioned runtime.
- PostgreSQL + S3 + SMTP real integration, multi-host failover and large-graph acceptance are not demonstrated by mocked Docker tests.
- `qa:prove-build-gates` now intentionally fails when the *unmodified* project is failing; first fix that real baseline rather than bypass it.
