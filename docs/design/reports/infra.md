# Action Plan · report of the infra area

Branch `area/infra`. Scope: layout and Compose, gateway, Swarm stack, environment template, public
addresses, shared-link route, timeouts, DOCX time budget, Dockerfiles with a test barrier, real
services and browser test harnesses, README and `docs/`.

Everything marked **verified** below was executed on this machine (macOS, Docker Desktop 29.1.3,
10 CPU, 8 GB VM) on 2026-11-09/10; the outputs are summarized in «Results of what was run».

## Status per step

| ID / item | Status | What was done |
|---|---|---|
| Layout (REQ_POSTGRES deployment part) | Done | `compose.yml` with services `gateway`, `app`, `backend`, `migrate`, `s3`, `db`; images `action-plan-<service>:${IMAGE_TAG:-8}`; `IMAGE_TAG=8`; MySQL/MariaDB services, profiles and volumes removed; `./s3` stays a bind mount at the root; the `./data` bind mount of the API removed (see «./data»). `src/<container>/Dockerfile` for app, backend, gateway, s3 (+ `src/app/e2e/Dockerfile`, test only). |
| REQ_GATEWAY_768 | Done, verified | `worker_connections 768`; `nginx -t` in the image build and in the container; `nginx -T`; open-file limit; no start warning under `nofile=1024` (the previous value 2048 warns); concurrency test with upstreams (results below). |
| REQ_LIMIT_NGINX | Done, verified | `client_max_body_size` = `GATEWAY_BODY_MAX` = **134217728** by default (server scope and the explicit upload routes: `/api/plan/upload/`, step and line attachments); `k/m/g` accepted and converted to bytes (binary, as nginx); a larger body → **413 JSON `request-too-large`** (`params.max` in bytes), distinct from the API's `upload-too-large`. Exactly 134217728 bytes pass the gateway (the API answers its own 413); 134217729 → gateway 413; a 70 MiB YAML inside a smaller body → API 413 `upload-too-large`. |
| REQ_SHARE_PATH | Done, verified | Links `{PUBLIC_APP_URL}/shr/{token}` built by the API (`buildShareUrl`, `ShareInfo.url`, `/api/config` `share.baseUrl`) and by the app as fallback (`{origin}{base}shr/{token}`); the app routes `/shr/…` to the read-only view (a malformed token shows «not available», never the sign-in); the gateway sends `/shr/` to the site; the site server answers it directly and on reload with `X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer`, `robots.txt` disallows `/shr/`; `SHARE_BASE_URL`/`SHARE_SUBDOMAIN` removed; the public read API `/api/share/{token}` unchanged (410 revoked/expired, 404 unknown). |
| REQ_URL_SERVICES | Done (multi-origin browser flow not verified in a real browser) | `PUBLIC_APP_URL` (replaces `PUBLIC_URL`) and `PUBLIC_API_URL` separate from internal hosts; validation at start (format, hosts in `ALLOWED_HOSTS`, `PUBLIC_API_URL` needs `PUBLIC_APP_URL`, `SESSION_COOKIE_SAMESITE=none` needs HTTPS, warning for different sites with Lax, warning when `OPS_EARLY_REPLY_MS ≥ GATEWAY_PROXY_TIMEOUT`); CORS credentials only for exact origins (site + `CORS_ORIGINS` list; `*` stays the default without credentials); CSRF origin check on cookie-authenticated changes (`403 origin-not-allowed`); cookie `SameSite` configurable; the site server writes the API origin into the page and the CSP; the app sends `/api/…` there. Main/backup PostgreSQL: main documented; backup variables belong to the backup area (integration point). |
| REQ_REPLICAS | Done; single host verified, multi-host **not verified** | `stack.yml` (Swarm): replicated `app`/`backend` spread by node, health checks, rolling updates start-first with rollback, `stop_grace_period`, secrets as `*_FILE` (new generic `NAME_FILE` support in `config/env.ts`), `migrate` as `replicated-job`, two gateways on `tasks.<service>`. Rendered with `docker stack config`. With compose: 2 app + 2 backend replicas, 300/300 requests OK while one API replica was stopped and restarted; two API instances on one real PostgreSQL in `test:docker` (session, op replay, shares, one stopped). |
| REQ_INPUT_REDUNDANT | Partial (design and docs; failover **not verified**) | Two gateways in `stack.yml`, routing-mesh publication, `/gateway-health`; `docs/swarm.md` says what each environment needs (redundant managed LB, or keepalived VIP; DNS-only is not failover) and the checks before switching traffic. No cluster or second balancer was available. |
| REQ_ENV_GUIDE, REQ_ENV_EXAMPLE, «Completar y documentar el template de entorno» | Done | `example.env` at the root: every variable read by this version and its services, base case + variants (same origin, split URLs on same/other site, external PostgreSQL, external S3, TLS, replicas/Swarm, everything external, backup disabled placeholder), example credentials marked `change-this`, internal variables listed; `.env` with the same settings (chmod 600 in the working tree; git cannot keep the mode: set it when packaging); `src/backend/test/env-inventory.test.ts`. |
| REQ_TIMEOUT_INCREASE, «Aumentar 30 % los timeouts» | Done, verified | `shared/config/src/timeouts.ts` ; browser, API, gateway, S3, SMTP, push, DB lock, shutdown and health checks updated; `.env` keeps `ACK_MINOR_MS=4000`, `ACK_MAJOR_MS=45000`, `OPS_POLL_MS=1500`; `docs/timeouts.md` (before/after/variable/first limit per operation); tests of the arithmetic, of the layer order and of slow answers inside/outside the new budget. |
| «Ampliar el límite de generación del Word» | Done (the API-side abort is the Word area's) | `DOCX_GENERATION_TIMEOUT_MS = 65 000` (2.5 × 26 s = 3.25 × 20 s); gateway route `/api/docs/` (and `/api/plan/yaml`) with `GATEWAY_DOCX_TIMEOUT=67s`; browser download 69 s. Verified through the gateway: `POST /api/docs/assistant` → 200 DOCX. |
| REQ_TEST_ENVIRONMENT | Done | `npm run test:docker`: two throw-away PostgreSQL 18.6 servers + versitygw started inside the `test` stage (health waits, seeded roles/DBs, cleanup on exit, no Docker socket); harness for other areas; UTC; lockfile-pinned. |
| REQ_TEST_CI | Done, verified | Each Dockerfile: `deps` → `test` (typecheck, coverage, test:docker) → `build` copies `/qa/tests-passed` then runs the build in its own `RUN`; gateway (`nginx -t`) and s3 (health) have their own test stages. Barrier proof with deliberately failing tests (app and backend): build exit 1, no image. Cache policy and `TEST_RUN_ID`. |
| REQ_TEST_E2E (harness) | Done (harness); results below | Playwright 1.65.0 in its pinned image (Chromium, Firefox, WebKit; no download at run time), `run.sh` with a throw-away stack of the final images; smoke specs: sign-in + diagram, offline reopen after a connected load, `/shr/{token}` direct/reload/revoked/malformed. |
| REQ_QA_COVERAGE (coverage config) | Done (config) | Coverage (this version provider: lines, functions, branches; text-summary, json-summary, html) runs in the `test` stages; summaries exported with `--target reports`. Thresholds not enforced (the 100 % target is reported, not gated). |
| README and docs | Done | `README.md` (this version, new empty instance, golden rules incl. protecting `.env`/`example.env`), `docs/operation.md` (install, update, rollback, cache of the tests), `docs/environment.md`, `docs/timeouts.md`, `docs/swarm.md`, `docs/testing.md`. |


## Results of what was run

### Gateway (REQ_GATEWAY_768, REQ_LIMIT_NGINX)

- `nginx -t` passes in the `test` stage of `src/gateway/Dockerfile` (the build asserts
  `worker_connections 768;` and `client_max_body_size 134217728;`) and in the running container.
- `nginx -T` of the running gateway: `worker_processes auto`, `worker_connections 768`,
  `client_max_body_size 134217728` (server and upload routes), `client_header_timeout 19500ms`,
  `client_body_timeout 39s`, `send_timeout 78s`, `keepalive_timeout 65s`, `proxy_connect_timeout 6500ms`,
  `proxy_read/send_timeout 13s`, `67s` on `/api/docs/` and `= /api/plan/yaml`, upstreams
  `backend:3001` / `app:3000` with `resolve`, `location ^~ /shr/`, `@request_too_large` returning JSON.
- Open files: Docker Desktop gives 1048576. Reproducing the deployment (`--ulimit nofile=1024:1024
  --cpuset-cpus 0-1` → 2 workers): master and workers `Max open files 1024`; `nginx -t` with 768 is
  clean; the same file with the previous version's 2048 prints `[warn] 2048 worker_connections exceed open file
  resource limit: 1024`; the start log of the 768 gateway has no warning.
- Concurrency through the gateway (2 workers, 1024 files, per-IP limits lifted for the test; each
  client on its own keep-alive connection, `/api/health` → backend → PostgreSQL and `/` → app, 3 rounds):

  | clients at once | requests | 200 | errors |
  |---|---|---|---|
  | 300 | 900 | 900 | — |
  | 600 | 1800 | 1685 | 115 ECONNRESET |
  | 1000 | 3000 | 2811 | 187 ECONNRESET, 2 × 500 |
  | 1400 | 4200 | 3736 | 464 ECONNRESET |
  | 2000 | 6000 | 5291 | 709 ECONNRESET |

  From 600 clients the log says `768 worker_connections are not enough` (each proxied request holds
  the client's connection and one to the upstream; connections are not spread evenly between the two
  workers). With the default per-IP limits (`GATEWAY_CONN_PER_IP=80`, `limit_req`) one address gets
  429 long before that. Capacity of 2 workers ≈ 1536 connections ≈ 700 requests in flight: far above
  the expected use, but it is the number to watch if the instance grows.
- 413: a body of 134217729 bytes → `413 {"error":{"code":"request-too-large",…,"params":{"max":134217728}}}`
  from the gateway; exactly 134217728 bytes pass the gateway and the API answers its own
  `413 upload-too-large` (`max` 132194304 = its JSON-upload limit today); a 70 MiB YAML in a body under
  128 MiB → API `413 upload-too-large`. Large bodies are buffered to a temporary file of the gateway
  (`[warn] a client request body is buffered…`, expected).
- CORS/CSRF through the gateway: preflight from `PUBLIC_APP_URL`'s origin → `204` with
  `Access-Control-Allow-Credentials: true`; another origin → ACAO without credentials; a change with
  the session cookie from another origin → `403 origin-not-allowed`; from the site → 200.

### Stack (compose.yml, throw-away project `apinfra`, 2 app + 2 backend replicas)

- `docker compose up --wait`: db, s3 healthy; migrate exit 0; app ×2, backend ×2, gateway healthy.
- Smoke tests of the final images (`src/backend/test-docker/smoke/stack.mjs`), run twice (the second
  time on the images rebuilt with coverage): **20/20 checks passed** — gateway and API health
  (db and storage up), the page with `ap-api-base`, public config with `share.baseUrl …/shr`,
  sign-in, a change with `X-Op-Id`, a PNG uploaded to S3 and read back, a shared link, `/shr/{token}`
  opened directly and reloaded (noindex, no Referer), public read API, revoked → 410, unknown → 404,
  and the three 413 cases above.
- DOCX through the gateway: `POST /api/docs/assistant` → 200, 34 432 bytes, Word 2007+ (0.07 s).
- One API replica stopped (`docker stop`, SIGTERM: «finishing the requests in flight») and restarted
  during 300 requests of a signed-in session, one every 50 ms: **300/300 answered 200**.
- Image markers: gateway «nginx -t passed», backend and app «tests passed», s3 «versitygw health passed».

### Test barrier (REQ_TEST_CI)

- Throw-away copy of `src/` with a deliberately failing test added to `app/test/` and to
  `backend/test/`: `docker build -f app/Dockerfile` and `docker build -f backend/Dockerfile` both
  exit 1 at the `test` stage (`× REQ_TEST_CI barrier: this test fails on purpose`), **no image
  `apinfra-barrier-app:fail` / `apinfra-barrier-backend:fail` exists afterwards**, and no step of
  the `build` stage ran. (Earlier, unplanned: a real failing test in the image build also stopped it.)
- `test:docker` inside the backend image: 2 PostgreSQL 18.6 servers + versitygw started, **7/7**
  passed, services stopped and folders removed (exit 0). Consecutive runs: the backend test
  stage passed 4 times in this session (one build, the parallel pair, the final build); **parallel**: two `--target test` builds with different `TEST_RUN_ID` at the same time,
  both passed (core 166, i18n 24, backend 182 + 8 skipped, test:docker 7). The first parallel attempt
  with Vitest's default workers failed with `cannot allocate memory` (8 GB VM): hence
  `TEST_MAX_WORKERS=2`.
- Coverage measured in the test stages (`--target reports`): backend lines 79.4 %, functions 80.4 %,
  branches 65.8 %; shared/core 84.9 / 85.1 / 68.2 %; shared/i18n 86.7 / 90.2 / 75 %; **app 11.2 / 6.2 /
  8.8 %** (the UI is mostly untested by Vitest: the largest gap against the 100 % target).

### Browsers (REQ_TEST_E2E), `npm run test:e2e` with Playwright 1.65.0

| Spec | Chromium | Firefox | WebKit |
|---|---|---|---|
| sign-in through the form, the diagram renders the plan | passed | passed | fixme (see below) |
| offline: the app itself reopens from its service-worker cache | passed | passed | fixme |
| REQ_OFFLINE_OPEN: the plan visible again without network | **failed** (expected on this branch: the app says «The plan needs a connection to open»; passes once the offline area keeps the copy of the plan) | **failed** (same) | fixme |
| `/shr/{token}` direct, reload, revoked → gone, malformed → «not available» | passed | passed | fixme |

WebKit: in the Linux WebKit of Playwright 1.65.0 the login page stops answering the automation one
to five seconds after it loads (`page.evaluate` never returns; static pages such as `/robots.txt`
work). Not resolved here: recorded for the views/PWA areas (splash Lottie/worker is a suspect, not
proved); the specs are `test.fixme` for WebKit until it passes.

## Tests added (all green: `npm run typecheck`, `npm test` → 166 + 24 + 190 + 94 = 474, baseline 416)

| File | Tests | What |
|---|---|---|
| `src/backend/test/urls.test.ts` | 14 | public URLs and combinations, SameSite, credentialed CORS, CSRF, share URLs (unit + HTTP on PGlite) |
| `src/backend/test/timeouts.test.ts` | 16 | ×1.3 arithmetic, DOCX 65 s, layer order, gateway/compose/stack/healthcheck defaults, `.env` values kept, slow S3 inside/outside 39 s, early-reply warning |
| `src/backend/test/env-inventory.test.ts` | 8 | every variable read is in `example.env` and vice versa, `.env` (when present) sets only documented settings, credentials marked, retired settings gone |
| `src/backend/test/env-secrets.test.ts` | 3 | `NAME_FILE` secrets |
| `src/backend/test/backups-files.test.ts` | 2 | per-replica YAML copies off on a read-only folder |
| `src/backend/test-docker/postgres.test.ts` | 7 | real PostgreSQL + versitygw: new instance, two instances, op replay, files, shares, one stopped |
| `src/app/test/share.test.ts` | +4 (5) | `/shr/` routing and link building (earlier cases adapted: this version deliberately changes the route) |
| `src/app/test/serve.test.ts` | 5 | the site server as a process: `/shr/` headers, robots, API origin in page and CSP, injection refused |
| `src/app/test/api-base.test.ts` | 3 | API origin sanitizing and `apiUrl` |
| `src/app/test/timeouts.test.ts` | 4 | 21 s ok / 27 s fails; DOCX 66 s ok / >69 s fails |
| `src/app/e2e/tests/smoke.spec.ts` | 4 × 3 browsers | see above |
| `src/backend/test-docker/smoke/stack.mjs` | 20 checks | final images |

Adapted earlier tests (deliberate this version changes): `config.test.ts` and `accounts.test.ts` (ACK defaults
2.6/39 s, S3 39 s, `PUBLIC_APP_URL`, no credentials for `*`).

## Environment variables and configuration

- New: `PUBLIC_APP_URL` (replaces `PUBLIC_URL`), `PUBLIC_API_URL`, `SESSION_COOKIE_SAMESITE`,
  `APP_REPLICAS` / `BACKEND_REPLICAS` (replace `WEB_REPLICAS` / `API_REPLICAS`), `GATEWAY_REPLICAS`,
  `REGISTRY`, `S3_DATA_DIR` (stack.yml), `GATEWAY_DOCX_TIMEOUT`, `GATEWAY_CONNECT_TIMEOUT`,
  `GATEWAY_CLIENT_BODY_TIMEOUT`, `GATEWAY_CLIENT_HEADER_TIMEOUT`, `GATEWAY_SEND_TIMEOUT` (the rate
  settings of the gateway are now passed by compose too), `*_FILE` for `ADMIN_PASSWORD`,
  `INITIAL_USER_PASSWORD`, `JWT_SECRET`, `DB_PASSWORD`, `DATABASE_URL`, `S3_ACCESS_KEY`,
  `S3_SECRET_KEY`, `GATEWAY_SECRET`, `VAPID_PRIVATE_KEY`; internal `BACKEND_UPSTREAM`, `APP_UPSTREAM`,
  `GATEWAY_BODY_MAX_BYTES`, build args `TEST_RUN_ID`, `TEST_MAX_WORKERS`.
- Removed: `SHARE_BASE_URL`, `SHARE_SUBDOMAIN`, `PUBLIC_URL`, `API_REPLICAS`, `WEB_REPLICAS`, the
  `mysql`/`mariadb` profiles. `GATEWAY_BODY_MAX` default 128000000 → 134217728; `IMAGE_TAG` 8.
- `shared/config`: new `timeouts.ts` (`TIMEOUT_FACTOR`, `REFERENCE_TIMEOUTS_MS`, `TIMEOUTS_MS`,
  `DOCX_GENERATION`, `DOCX_GENERATION_TIMEOUT_MS`, `GATEWAY_TIMEOUTS`, `HEALTHCHECK_TIMEOUT`,
  `LAYER_MARGIN_MS`), `UI_TIMING.localeHintTimeoutMs`, `UI_TIMING.serviceWorkerInstallTimeoutMs`,
  `OPS.askTimeoutMs`, `OPS.abandonLockMs`, `STORAGE.requestTimeoutS/MinS/MaxS`,
  `NOTIFICATIONS.pushTimeoutMs`, `SHARES.routePrefix` (`SHARES.defaultSubdomain` removed).

## Endpoints and contracts

- No new route. `ShareInfo.url` (optional, `{PUBLIC_APP_URL}/shr/{token}` or null);
  `PublicConfig.share` is `{ baseUrl }` (no `subdomain`).
- New error codes (`API_ERROR_CODES`, five locales): `request-too-large` (gateway 413, `params.max`)
  and `origin-not-allowed` (CSRF, `params.origin`).
- Behaviour: CORS credentials only for exact origins; cookie `SameSite` configurable; the site route
  `/shr/{token}`.

## Integration points for other areas

- **Word (DOCX)**: abort the generation after `DOCX_GENERATION.timeoutMs` (65 s) with a JSON error;
  the client already waits `DOCX_GENERATION.clientTimeoutMs` (`api.assistantDoc`, `api.downloadYaml`)
  and the gateway 67 s on `/api/docs/` and `/api/plan/yaml`. If the route moves, keep it under
  `/api/docs/` (or add it to the gateway's long-timeout locations).
- **YAML limit (REQ_LIMIT_YAML)**: the gateway accepts 134217728 bytes; the API's JSON-upload body
  limit is today `MAX_UPLOAD_KB×1000×2 + 4 MiB` = 132194304. With 64 MiB of YAML the API body limit
  must stay ≤ 128 MiB (multipart/binary as the spec suggests). New upload routes outside
  `/api/plan/upload/` and the attachment routes still get 128 MiB (server scope); add them to the
  explicit upload location for clarity. Rename/remove `MAX_UPLOAD_KB` in `example.env` together with the code.
- **Mail settings → admin panel (services)**: delete the «E-mail (old settings)» section of
  `example.env` and `.env` (`SMTP_*`, `SMTP_PASSWORD_FILE`, `MAIL_FROM*`, `ADMIN_EMAIL`,
  `PASSWORD_RESET_ENABLED`) when the reads go; `DYNAMIC_READS` of the inventory test lists
  `SMTP_PASSWORD_FILE` (remove it then). A secrets-encryption key, if added, goes into `example.env`
  (and into `SECRET_FILE_VARIABLES` for `_FILE` support).
- **Backup**: no reply received yet. Needed: the backup service command and health check (to add
  `backup` and `db-backup` to compose.yml/stack.yml), and the `BACKUP_*` variables in `example.env`
  (the inventory test lists any missing); `test-docker` already starts a second PostgreSQL
  (`TEST_PG_BACKUP_URL`, `wal_level=logical`). If logical decoding is used in production, the `db`
  service needs `-c wal_level=logical` (not set yet). `BackupFiles` (per-replica YAML) is now off
  on read-only folders; retire it if the backup area replaces it.
- **Offline/PWA**: the service worker must handle the API on another origin when `PUBLIC_API_URL` is
  set (requests go to `apiUrl(path)`); `OFFLINE.navigationTimeoutMs` is now 5.2 s (render local first).
  The E2E spec `REQ_OFFLINE_OPEN` is waiting for the offline copy of the plan. WebKit hang above.
- **Every area**: a new env read must be documented in `example.env` (the test says what is
  missing); new API calls must go through `send`/`fetchAttempt`/`xhrAttempt`/`apiUrl` so they work
  with a separate API origin; new E2E journeys go next to `src/app/e2e/tests/smoke.spec.ts`; real-PG
  tests in `src/backend/test-docker/`.
- **Integrator**: `.env` must be `chmod 600` on the server and never enters the delivered zip (git does not
  keep the mode). `npm run test:e2e` builds the images and needs ~2.5 GB for the Playwright image.

## Small edits outside the listed files (all minimal)

`backend/src/http/routes/auth.ts`, `account.ts` (cookie options), `services/notifications.ts`,
`services/ops.ts` (timeout constants), `services/backups.ts` + `wiring.ts` (read-only guard, share
URL base), `cli/commands.ts` (log config warnings), `app/src/app/connection.ts`, `pwa.ts`,
`i18n/index.ts`, `views/attachments/Viewer.tsx` (`credentials: 'include'`), `main.tsx`,
`shared/core/src/api.ts`, the five `messages/<locale>.ts` (two error codes), `backend/tsconfig.json`
(includes `test-docker`), `package.json` scripts (`test:docker`, `test:e2e`, `coverage:docker`).

## Not verified / limitations

- **Multi-host Swarm, host failover, a redundant balancer or keepalived VIP: not verified** (no
  cluster). `stack.yml` was only rendered (`docker stack config`); `docker stack deploy` was not run
  (this Docker is not a swarm manager, and switching it would change the machine's Docker).
- The LXC deployment (CTID, IP, DNS, proxy: `REQ_ITER_*`, `REQ_END`) is out of scope and not done.
- A real browser on a phone, the PWA installation dialogs and real notifications: not tested.
- Split-origin sessions in a real browser (cookies across sites) were tested at HTTP level only
  (inject and curl through the gateway), not with two real origins and TLS.
- The 1024-files / 2-core reproduction was done with Docker limits on this Mac, not on the LXC.
- WebKit E2E (see above) and the `REQ_OFFLINE_OPEN` spec fail on this branch.
- App coverage is low (11 %); thresholds are reported, not enforced.
