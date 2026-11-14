# Docker Multi-stage and QA profiles

The Dockerfile stages are enforced by dependencies, not only names:

| Image | Build stages | Fresh runtime target |
| --- | --- | --- |
| API | `sources → test → builder → runtime-deps` | `target` copies the API bundle and runtime dependencies |
| Web | `sources → test → builder` | `target` copies the static frontend and server |
| Gateway | `builder` validates the expanded Nginx template | `target` copies validated template and entrypoint |
| S3 | `builder` verifies `versitygw --version` and validates the storage entrypoint syntax | `target` copies the validated entrypoint, requires builder proof and installs `su-exec` |
| Dev/QA | A **single stage** with all source files and dev dependencies | No production target |

The API builder also derives a reduced, integrity-pinned npm lock from the
repository lockfile for `sharp`, `@napi-rs/canvas`, `pdfjs-dist` and all their
locked transitive/platform dependencies. The temporary lock lives in
`api/.runtime-lock/`, is excluded from Git and build contexts, and is copied
**only into** the `runtime-deps` stage; it is **not** shipped in `target`.
`runtime-deps` uses `npm ci --omit=dev --ignore-scripts`, not an unlocked
`npm install`. Native Alpine musl binaries for amd64 and arm64 are required
by the lock generator. The build fails if a version or required binary is missing.

The API builder also checks its shell entrypoint; the API, Web, and S3 final targets copy their startup scripts from builders rather than directly from the source context.

The API and Web `test` stages run `npm run qa:prod:build`, which includes typecheck,
`test:prod:unit`, `coverage:prod` and measured coverage evidence before the build. Their
final targets inherit **none** of their builder layers, but the builders cannot skip their
test markers. Do not confuse these build-time tests with the runtime QA suite.

## Canonical npm commands

| Command | What it executes |
| --- | --- |
| `npm run test:dev` | The normal tests, including all native families, backup and five Vitest workspaces |
| `npm run test:dev:acceptance`, `test:dev:smtp`, `test:dev:avatar`, `test:dev:metrics`, `test:dev:domain`, `test:dev:groups`, `test:dev:editor`, `test:dev:backup` | Eight independently reported functional development-test families |
| `npm run test:dev:docker:contracts` | Native contracts for Dockerfiles, Docker QA orchestration, fake-image smoke and report integrity; no live daemon is required and none is claimed |
| `npm run test:dev:config`, `test:dev:core`, `test:dev:i18n`, `test:dev:api`, `test:dev:web` | Five independently reported development Vitest workspaces |
| `npm run coverage:dev` | Five workspaces, each summary and weighted overall summary |
| `npm run qa:dev:docker:container` | Entrypoint of the disposable development image; runs the complete dev suite. Legacy `qa:dev:container` aliases it |
| `npm run qa:dev:docker:real` | Real disposable PostgreSQL/S3/SMTP integration **inside** QA; refuses to run outside the guarded Compose fixture |
| `npm run qa:dev:docker:coverage` | One dev image; typecheck, tests, coverage, web build, real PostgreSQL/S3/SMTP and Chromium |
| `npm run qa:dev:docker:full` | Dev Docker QA, four production Docker builds, final image smoke and negative gates |
| `npm run qa:dev:coverage:evidence`, `npm run qa:prod:coverage:evidence` | Verify source coverage against the same measured baseline; the selected profile is explicit |
| `npm run qa:prod:build` | Required build-time test gate; does not run Docker itself |
| `npm run qa:prod:docker:build` | Build all four independent production targets, with their gates |
| `npm run docker:build:clean` | Rebuild all services selected by the current Compose configuration without build cache, with full plain progress logs; does not start or stop containers |
| `npm run qa:prod:docker:smoke:final -- --use-existing` | Execute final images using only loopback and fake credentials |
| `npm run qa:prod:docker:prove-build-gates` | Negative mutation tests of fresh production Docker builds |

The equivalent direct command is `docker compose --progress=plain build --no-cache`.
`--progress` is a global Compose option (before `build`) and `--no-cache` is
a build option. This command uses the current Compose deployment environment;
it is separate from the isolated QA suite and from its negative build-gate tests.

Add `:low-ram` to dev Docker coverage/full or production Docker build for two workers.
The old `npm test`, `npm run coverage`, `qa:docker` and `qa:smoke:final` remain aliases.
The previous `test:backup`, `test:*:runtime` and `qa:real` commands also remain compatibility
aliases; the normal test runner calls only the named `test:dev:*` families, and the
disposable Docker runner uses `qa:dev:docker:real`.
Docker-dependent commands include `docker` in their canonical names. The QA runner checks
for the **local** Docker daemon and refuses remote contexts. No QA service publishes host
ports or mounts host production data/credentials.
In particular, invoking the real-infrastructure Vitest selection directly outside QA
must not produce a misleading green run with all tests skipped: the canonical command
checks the disposable fixture before launching Vitest.

## Reports and coverage

`reports/dev-tests-summary.json` records every ordinary suite and its passed/failed/skipped
counts. `reports/coverage-summary.json` contains each of the five workspaces and the weighted
total of their **measured units**. `reports/coverage-evidence.json` applies existing floor checks.

Chromium exercises actual React login, authentication, desktop, mobile, offline service
worker, update, logout and read-only share using the compiled frontend. Its separate
`reports/coverage-browser.json` measures **functions executed in the generated JS bundles**
using Chrome DevTools precise coverage. It is not TypeScript line coverage and is **not
arithmetically combined** with Istanbul. Browser evidence includes per-view readiness,
navigation timing (which belongs to the original document for same-document SPA views),
cumulative resources and per-view resource deltas (reset on full navigation),
sanitized console logs (with cross-checked severity totals and a bounded sample) and five validated PNG screenshots.
Both current and legacy WebDriver log endpoints are supported. If neither exposes console
logs, the browser suite fails rather than silently declaring zero messages.
Unhandled JS exceptions and missing views/screenshots fail QA.
On failure the browser additionally tries to preserve `reports/browser/failure.png`
and a redacted `reports/browser/failure-console.json`, without overwriting the successful
`login.png` screenshot. These are diagnostics, never passing evidence.

`reports/qa-final-summary.json` validates test-suite inventory, two integration rounds,
workspace totals, Chromium results and screenshot integrity. `qa/run.mjs` checks the exported
final report on the host before success and retains full per-workspace reports under
`reports/qa-docker/<isolated-project>/coverage/`. Failed runs preserve partial evidence in
`reports/qa-failed/<isolated-project>/`, without reporting it as passing coverage.

Production smoke runs API CLI/worker-native binaries, effective Gateway configuration,
Versity Gateway executable **and the actual S3 entrypoint/health endpoint** (with disposable credentials and a tmpfs), plus served HTML/JS/CSS/PWA assets. It uses images built from
fresh runtime bases; the images contain neither dev sources nor test dependencies.
The smoke also opens all four final filesystems without their entrypoints, requires their
runtime artifacts, rejects leaked source/QA directories and checks the S3 builder marker
is absent. This is an executable check of final artifacts, not merely Dockerfile structure.
Source-coverage percentages are recomputed from covered/total counts and checked against
the independent coverage-evidence report and its nonzero regression floors.

**Verification requirement:** these scripts must be run with npm dependencies and Docker
available before declaring a production release. Static checks or mocked Docker tests do
not prove the final images work.

The gateway validates a rendered template using Nginx, including the `$http_host` → `$forward_host` mapping. Its earlier `$is_request_port` variable did not exist and prevented nginx startup. The mapping preserves explicit `Host: localhost:8080` for origin checks.

### QA temp directory and mocked CLI regression tests

The QA runner preserves Docker’s non-executable `/tmp` mount and sets `TMPDIR=/qa/.qa-tmp` (writable by the unprivileged `node` user) for mock `npm`/`docker` shell commands. The API, web and QA test stages copy the public `.gitignore` so runtime-lock contracts can be asserted in a clean context; no private `.env` is copied. Nested TAP fixtures are parsed by the targeted test only, not propagated to the outer test totals.
