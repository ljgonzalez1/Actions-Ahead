# Tests of Action Plan

REQ_TEST_ENVIRONMENT, REQ_TEST_CI, REQ_TEST_E2E and REQ_QA_COVERAGE. Every command runs from `src/`.

The checks live in three places, each with its own purpose:

| Place | Command | Needs | What it proves |
|---|---|---|---|
| Your machine | `npm run qa` | Node.js 24+, 2 CPU cores, 4 GB of memory | the code: lint, type check, every unit and integration test, coverage floors, docs and versions |
| Your machine, with Docker | `npm run qa:docker` | Docker Engine with Compose v2 | the application **from its sources** on real services and real browsers, without building a production image |
| Image builds | `docker compose build` | Docker (BuildKit) | each image is built only from code that passes lint, type check and its tests |

> Local lint, tests, coverage and QA need **at least 2 CPU cores and 4 GB of memory**. The tests run
> two workers (`--maxWorkers=2`); the Docker QA starts about ten containers.

## 💻 On your machine

```bash
npm ci --no-fund --ignore-scripts
npm run lint        # oxlint with --deny-warnings, then the shell scripts (POSIX sh, ShellCheck if installed)
npm run typecheck   # TypeScript 7 (tsgo) of every workspace, tests included
npm test            # Vitest of every workspace (2 workers), then the tests of scripts/ and qa/ (node:test)
npm run coverage    # the same with coverage, then the floors (scripts/coverage-floors.json)
npm run check       # versions (one version, no old one left) and docs (links, anchors, README, settings table)
npm run qa          # all of the above, in that order
```

| Workspace | Environment | What its tests cover |
|---|---|---|
| `shared/config` | Node | the derived values: timeouts and their layers, addresses of the API, locales, colours, examples |
| `shared/core` | Node | the plan format, the engine, the layout, sanitizers, file names, the YAML loader |
| `shared/i18n` | Node | every message in every language, regional rules (French of Canada, Chilean Spanish, Brazilian Portuguese, British and American English), the practice texts |
| `backend` | Node, PGlite (PostgreSQL in memory), an SMTP sink | the API through HTTP: accounts, plans, uploads, Word documents, mail outbox, error reports, backup logic, the OpenAPI contract, the deployment files (`compose.yml`, `stack.yml`, `example.env`, the gateway template) |
| `app` | jsdom | the logic of the app and its components: views, dialogs, the tutorial and its practice, the importer, offline storage, error handling, the site server as a process |
| `scripts/`, `qa/` | `node --test` | the checks of the repository themselves, the Docker QA, the build gates, the image smoke test, the package helper of the Dockerfiles |

**Coverage.** `npm run coverage` writes `coverage/` in each workspace (HTML and
`coverage-summary.json`) and checks lines, statements, functions and branches against
`scripts/coverage-floors.json`. The evidence of every run is kept in `src/coverage/summary.md` and
`summary.json` (date, commit, Node.js, measured values and floors; git ignores them, CI keeps them as
an artifact of the run). Floors only go up:
`node scripts/coverage.mjs --raise` sets them to the measured values minus one point.

**ShellCheck.** `npm run lint` runs it when it is installed; `SHELLCHECK=required` makes its absence
an error (CI), `SHELLCHECK=skip` never runs it.

## 🐳 Docker QA, without production images

```bash
npm run qa:docker                       # integration, stack, e2e, smoke
npm run qa:docker -- --unit             # also lint, type check and every unit test inside the Alpine image
npm run qa:docker -- --coverage         # coverage of the integration suite (src/qa/out/coverage-docker)
npm run qa:docker -- --only=integration
npm run qa:docker -- --browsers=chromium
npm run qa:docker -- --keep             # leaves the stack running (prints how to remove it)
npm run screenshots                     # the 16 screenshots of the landing page and of the README
```

`src/qa/docker.mjs` starts a throw-away Compose project (`src/qa/compose.yml`) with upstream images
only — the same base images the production Dockerfiles use, read from them:

| Phase | What runs |
|---|---|
| services | two PostgreSQL servers (main and backup, in memory), versitygw (S3), Mailpit (SMTP) |
| prepare | the checkout is copied (read-only) into a volume; `npm ci` for the C library of the image (musl on Alpine); the API bundle and the site are built |
| unit (opt-in) | `npm run lint`, `typecheck` and `npm test` inside the Linux image |
| integration | `backend/test-docker`: an empty instance initialized by `migrate`, two API instances sharing state, files on the real S3, the backup on the second PostgreSQL |
| stack | `migrate`, two API instances, the site and the nginx gateway with the configuration of `src/gateway`; `nginx -t`, 768 connections and 128 MiB are checked in the running gateway |
| e2e | Playwright (Chromium, Firefox, WebKit) in the network of the gateway (`http://localhost:8080`, a secure context) |
| smoke | `backend/test-docker/smoke/stack.mjs`: health, sign-in, a change, an upload to S3, shared links, the 413 of the gateway and of the API |
| screens (opt-in) | the screenshots, turned into WebP and copied to `src/app/public/screens` and `assets/screens` |

Safety: a random project name, no published port, an internal network (only the step that
downloads npm packages can go out), example credentials only (`src/qa/qa.env`), only the local Docker
daemon, and `down --volumes` of that project at the end, also on failure or Ctrl-C. The `.env` of an
installation is never read. Reports go to `src/qa/out/`. The npm packages are kept between runs in
the volume `action-plan-qa-npm-cache` (`docker volume rm action-plan-qa-npm-cache` removes it).

Every image can be replaced from the shell: `QA_NODE_IMAGE`, `QA_POSTGRES_IMAGE`,
`QA_VERSITYGW_IMAGE`, `QA_NGINX_IMAGE`, `QA_MAILPIT_IMAGE`, `QA_PLAYWRIGHT_IMAGE` (for example
`QA_NODE_IMAGE=node:26.13.1-slim` to run everything on Debian). Behind a proxy that inspects TLS,
`QA_CA_CERT=/path/to/ca.pem` gives the npm downloads its certificate authority.

## 🧱 The barrier of the Dockerfiles (REQ_TEST_CI)

Each deployable image depends on the checks of its own revision:

```
deps ──► test (lint, type check, tests) ──► /qa/tests-passed
   └───► build ◄── COPY --from=test /qa/tests-passed   (then the build itself)
              └──► final image (+ /usr/share/action-plan/<image>-tests-passed)
```

- `backend`: oxlint, type check and tests of config, core, i18n and backend.
- `app`: oxlint, type check and tests of config, core, i18n and app.
- `gateway`: the template is rendered as at start and `nginx -t` checks it.
- `s3`: versitygw starts with throw-away folders and answers its health check.

The builds run no coverage and nothing that needs Docker (that is the job of the two places above).
A failing check stops `docker compose build` and **no image is produced**: BuildKit cannot skip the
`test` stage, because the build stage copies its marker. `npm run qa:build-gates` proves it on a
throw-away copy: a lint error, a type error and a failing test are added one at a time to
`shared/core`, and each one must stop the build of the final backend and app images (and an invalid
directive must stop the gateway).

**Resources.** The tests of the images run with `--maxWorkers=2` (`TEST_MAX_WORKERS`, a build
argument). On a larger build machine: `--build-arg TEST_MAX_WORKERS=6`.

**Cache.** BuildKit reuses a stage whose inputs did not change (the same revision already passed).
To force a fresh run: `--build-arg TEST_RUN_ID="$(date +%s)"` or `--no-cache`.

**Behind a proxy that inspects TLS.** `BUILD_CA_FILE=/path/to/ca.pem` (in `.env` or in the shell)
gives the downloads of npm and of the system packages that authority, as the build secret
`build_ca`: it never stays in an image. `npm run qa:images`, `npm run qa:build-gates` and
`npm run qa:e2e` read it from the shell too.

## 🌐 Browser tests

The specs of `src/app/e2e/tests/` run against any stack:

- `npm run qa:docker`: the stack built from the sources (see above);
- `npm run qa:e2e`: the **final images** (`app/e2e/run.sh` builds them with their checks, starts the
  throw-away project `ape2e` with `e2e.env`, runs the Playwright image in the network of its gateway
  and removes that project). `E2E_NO_BUILD=1` reuses images already built; `E2E_KEEP=1` leaves the
  stack running.

| Spec | What it covers |
|---|---|
| `smoke.spec.ts` | sign-in through the form and the diagram, the app opening again offline (service worker), `/shr/{token}` opened, reloaded, revoked and malformed |
| `landing.spec.ts` | the screenshots of the four views load in the light and in the dark theme, phones get the phone pictures, no account request without e-mail settings |
| `views.spec.ts` | an example plan in every view and panel, in both themes, with no error in the console; the search |
| `import.spec.ts` | the importer reads `.yaml`, `.yml` (and Notepad's `.txt`) and refuses other files with the reason |
| `errors.spec.ts` | a browser reports an error and gets its reference; the administration reads and changes the daily limit of error e-mails; an unknown address opens the app |

`npm run qa:images` checks the final images themselves: their health checks and markers, no source
code or development tools inside, the drop from root to the user of the backend and s3 images (by
name and by `PUID:PGID`), the bundle and the command line of the API, the site server
(page, bundle, service worker, version, manifest), the gateway configuration (`nginx -t`) and the
storage.

Variables of the harnesses (never settings of an installation): `E2E_BASE_URL`, `E2E_USER`,
`E2E_PASSWORD`, `E2E_ADMIN`, `E2E_ADMIN_PASSWORD`, `E2E_EXAMPLES`, `E2E_OUT`, `E2E_SCREENS`,
`E2E_NO_BUILD`, `E2E_KEEP`; `TEST_PG_URL`, `TEST_PG_BACKUP_URL`, `TEST_S3_ENDPOINT`,
`TEST_S3_ACCESS_KEY`, `TEST_S3_SECRET_KEY`, `TEST_S3_BUCKET` (the real-services suite); `SMOKE_URL`,
`SMOKE_USER`, `SMOKE_PASSWORD`, `SMOKE_BODY_MAX` (the smoke checks).

## ✍️ Adding tests

- Unit and integration: next to the others in `<workspace>/test/`. Interface tests start with
  `// @vitest-environment jsdom` and use `app/test/flows/dom.ts` (`mount`, `click`, `type`, `flush`…);
  API tests use `backend/test/helpers.ts` (`startApp`, `mailReady`, an SMTP sink).
- Real services: `src/backend/test-docker/*.test.ts` with `test-docker/harness.ts` (`emptyDatabase`,
  `migrateInstance`, `startInstance`, `sameSessionOn`), skipped unless the services are there
  (`describe.skipIf(!hasRealServices)`). Files run one after another; each starts from an empty
  database.
- Browsers: `src/app/e2e/tests/*.spec.ts` with the helpers of `tests/support.ts` (`apiAs`,
  `loadExample`, `collectErrors`, `signIn`). Collect the console errors of every page: the real site
  must not write any.

## 🔁 Continuous integration

`.github/workflows/quality.yml` runs the local checks (ShellCheck required, coverage evidence
uploaded), then the Docker QA and the final images with their browser tests; the build-gate proof
runs weekly and on demand. The dependency audit is shown, never blocking: `npm ci` prints its summary
(here and in the image builds) and the checks job prints the full `npm audit` report as an
informative step.
