# Tests of Action Plan v0.8.1

AP2_TEST_ENTORNO, AP2_TEST_CI, AP2_TEST_E2E, AP2_QA_COBERTURA and section 10 of the spec.

## The suites

| Suite | Command (from `src/`) | What it runs | Where it runs |
|---|---|---|---|
| Typecheck | `npm run typecheck` | `tsc --noEmit` of the five workspaces | locally, and in the `test` stage of each image |
| Unit and integration | `npm test` | Vitest of `shared/core`, `shared/i18n`, `backend` (API through HTTP on PGlite, an in-process PostgreSQL) and `app` (logic, components, the site server as a process) | locally, and in the `test` stage of the images |
| Coverage | `npm run coverage` | the same, measuring lines, functions and branches per workspace (`<workspace>/coverage/`: HTML, `coverage-summary.json`) | locally, and in the `test` stage (its summaries: `--target reports`) |
| Real services | `npm run test:docker` | `src/backend/test-docker/`: the API on a **real PostgreSQL 18** (main and backup, two servers) and the **real S3-compatible storage** (versitygw): empty-instance initialization, two API instances sharing state, files, shared links | inside the `test` stage of `src/backend/Dockerfile` (it installs PostgreSQL and versitygw there; no Docker socket) |
| Browsers | `npm run test:e2e` | Playwright (Chromium, Firefox, WebKit) against a throw-away stack of the final images | its own image `src/app/e2e/Dockerfile`, started by `src/app/e2e/run.sh` (needs Docker) |
| Smoke tests of the final images | `node src/backend/test-docker/smoke/stack.mjs` | start, health, API, sign-in, a change, an upload to S3, `/shr/{token}`, the 413 of the gateway and of the API | against any running stack (`SMOKE_URL`, `SMOKE_USER`, `SMOKE_PASSWORD`) |

Versions are fixed by `src/package-lock.json` (and `src/app/e2e/package-lock.json` for Playwright
1.65.0, the same version as its pinned image), the base images by exact tags, the time zone of the
test stages is UTC, and the time-dependent tests use a controlled clock.

## The barrier of the Dockerfiles (AP2_TEST_CI)

Each deployable image depends on the tests of its own revision:

```
deps ──► test (typecheck, coverage, test:docker) ──► /qa/tests-passed
   └───► build ◄── COPY --from=test /qa/tests-passed   (then RUN npm run build: a separate step)
              └──► final image (+ /usr/share/action-plan/*-tests-passed)
```

- `backend`: typecheck of config, i18n, core and backend; coverage of core, i18n and backend;
  `npm run test:docker` (real PostgreSQL ×2 + versitygw).
- `app`: typecheck of config, i18n, core and app; coverage of core, i18n and app.
- `gateway`: the template is rendered as at start and `nginx -t` checks it (`worker_connections 768`,
  `client_max_body_size 134217728` asserted).
- `s3`: versitygw starts with throw-away folders and answers its health check.

A test that fails stops `docker compose build` with a non-zero exit code and **no image is
produced**: BuildKit cannot skip the `test` stage, because the build stage copies its marker.
Building each target on its own (`docker build -f backend/Dockerfile .`, `docker build -f
app/Dockerfile .`) keeps the same barrier. The proof (a throw-away copy with a deliberately failing
test, no image produced) is recorded in `docs/v0.8.1/reports/infra.md`.

**Resources.** Each backend test file starts its own in-process PostgreSQL (PGlite), so memory grows
with the test workers: the images run them with `--maxWorkers=2` (`TEST_MAX_WORKERS`, a build
argument). Two builds of 9 workers each exhausted the 8 GB of the Docker VM of this machine
(«cannot allocate memory»: the build failed, no image); with 2 workers two parallel runs passed in
about 50 s each. On a larger build machine: `--build-arg TEST_MAX_WORKERS=6`.

**Cache.** BuildKit reuses a stage whose inputs did not change (same sources and lockfile: the same
revision already passed). To force a fresh run: `--build-arg TEST_RUN_ID="$(date +%s)"` or
`--no-cache`. Keep the log with `--progress=plain … 2>&1 | tee build.log`.

## Browser tests (AP2_TEST_E2E)

```bash
cd src && npm run test:e2e                 # builds the images (with their tests), then the browsers
E2E_NO_BUILD=1 npm run test:e2e            # reuses images already built
E2E_KEEP=1 npm run test:e2e                # leaves the throw-away stack «ape2e» running
```

`run.sh` starts a throw-away Compose project `ape2e` with `src/app/e2e/e2e.env` (example values
only) and a temporary S3 folder, runs the Playwright image inside the network of its gateway
(`http://localhost:8080`, a secure context so the service worker works), writes the HTML report,
the JSON results and the traces of failures to `src/app/e2e/out/`, and removes that project: its
containers and its two volumes (`ape2e_pgdata`, `ape2e_gateway-key`), never those of an
installation. The browsers come with the pinned image (`mcr.microsoft.com/playwright:v1.65.0-noble`,
about 2.5 GB): nothing is downloaded at run time.

The smoke specs (`src/app/e2e/tests/smoke.spec.ts`) cover sign-in through the form and the diagram,
the app opening again without network after a connected load (the service worker), and
`/shr/{token}` opened directly, reloaded, revoked and malformed. Other areas add their journeys
(calendar, board, import, Word, shortcuts, offline queue) next to them. A browser emulates a device:
installation dialogs, the iPhone launcher, real notifications and hardware are recorded apart.

Variables of the harness (not settings of an installation): `E2E_BASE_URL`, `E2E_USER`,
`E2E_PASSWORD`, `E2E_NO_BUILD`, `E2E_KEEP`; `TEST_PG_URL`, `TEST_PG_BACKUP_URL`, `TEST_S3_ENDPOINT`,
`TEST_S3_ACCESS_KEY`, `TEST_S3_SECRET_KEY`, `TEST_S3_BUCKET` (test:docker, to use services already
running); `SMOKE_URL`, `SMOKE_USER`, `SMOKE_PASSWORD`, `SMOKE_BODY_MAX` (smoke tests).

## Adding tests to the real-services suite

Put `*.test.ts` files in `src/backend/test-docker/` and use `test-docker/harness.ts`
(`emptyDatabase`, `migrateInstance`, `startInstance`, `sameSessionOn`). Skip them unless the
services are there: `describe.skipIf(!hasRealServices)` (or, for the backup database,
`!REAL.pgBackupUrl`). Files run one after another (they share the two databases); each one starts
from an empty database. PostgreSQL runs with `wal_level=logical` (logical decoding is available).
