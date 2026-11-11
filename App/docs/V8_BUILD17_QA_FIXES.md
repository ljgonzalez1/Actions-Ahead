# Build 17 — Coverage and Docker quality-gate corrections

This update responds to the reported 2026-11-11 host QA execution. It continues from build 16 without lowering any coverage floor, suppressing native regressions or bypassing the production Docker test stages.

## Observed failures and corrections

1. `qa:coverage:evidence` rejected `web` function coverage (271 / 3,205 functions = 8.45%; floor 10%). The floor remains at 10%. Additional Vitest suites now exercise actual UI transitions, browser/device preferences, editor document conversions, date and filename formatting, canvas measurement, diagram labels, and typed HTTP errors. These are behavior assertions, not snapshot-only imports. **The exact resulting percentage must be measured with `npm run coverage`** on a machine with npm dependencies installed; this environment could not fetch them.
2. The real-infrastructure runner used `--minWorkers=1`, a flag rejected by the installed Vitest CLI. `qa:real` now uses the supported `--maxWorkers=1` argument and still runs twice through `qa:real:twice`. A native regression verifies the script retains one worker and excludes the unsupported argument.
3. Production Docker stages execute native tests that read `.dockerignore`, but their `sources` stages copied no such file. Both `api/Dockerfile` and `web/Dockerfile` now explicitly copy `.dockerignore` to `/src/.dockerignore`. This is the public build-context policy, **not** a private `.env`; the existing exclusion rules for private environment files, credentials, S3 data, and dependencies are preserved. The native Dockerfile guard now requires that explicit copy.
4. The Docker-build mutation QA and the final-image smoke were blocked by the missing policy file in the clean baseline, so they could not prove image gate behavior. Correcting the baseline allows the negative tests to run; they still must be proven on a host with Docker.

## Verification

Executed here:

- `npm run test:acceptance:runtime` — **38 passed**, including the Docker policy, baseline-mutation and single-worker CLI regressions.
- The focused infrastructure/image test subset — **17 passed**.
- Syntax parsing of all added TypeScript tests using the globally installed TypeScript parser — no parse errors.
- ZIP CRC/integrity verification and documentation-link check on the updated package.

Not executed here because npm dependencies could not be installed or Docker is unavailable:

- Full `npm run typecheck`, `npm test`, `npm run coverage`, and `npm run qa:coverage:evidence`.
- Real PostgreSQL/S3/SMTP/browser QA, Docker mutation builds, and final-image smoke.

### Required host verification

From `App/`, run all commands **without assuming earlier success after a failure**:

```sh
npm ci --no-fund --ignore-scripts
npm run typecheck && npm test && npm run coverage && npm run qa:coverage:evidence && npm run qa:docker && npm run qa:prove-build-gates && npm run build && npm run qa:smoke:final
```

The first failing command determines the next corrective action. The new tests deliberately do not weaken the coverage threshold.
