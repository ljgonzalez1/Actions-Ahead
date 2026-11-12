# Timeouts of Action Plan v0.8.3

AP2_TIMEOUT_AUMENTAR and the owner's items «Aumentar 30 % los timeouts predeterminados» and
«Ampliar el límite de generación del Word».

- Every **reference** timeout that covers a request or a transfer is multiplied by **1.30** (the
  «Reference» column below). Intervals, margins, retries and processing limits keep their reference
  value (they are not request timeouts).
- Values **set explicitly** in `.env` are kept as they are (only the defaults are derived): the
  example `.env` sets `ACK_MINOR_MS=4000`, `ACK_MAJOR_MS=45000` and `OPS_POLL_MS=1500`; settings left
  commented take the adjusted default.
- The DOCX generation (replace and edit) gets **2.50 × the adjusted timeout = 3.25 × the reference one**.
- The single source is `src/shared/config/src/timeouts.ts` (`REFERENCE_TIMEOUTS_MS`, `TIMEOUTS_MS`,
  `DOCX_GENERATION`, `GATEWAY_TIMEOUTS`); the defaults of the gateway (`src/gateway/Dockerfile`,
  `compose.yml`, `stack.yml`) and the health checks of every image are checked against it by
  `src/backend/test/timeouts.test.ts`.

## The order of the layers

The inner layer stops first, so its error (JSON with a code and what to do) reaches the person
instead of a cut connection:

```
ordinary change    API «in progress» 10.4 s  <  gateway idle read 13 s  <  browser keeps asking (ACK + 13 s)
ordinary read      gateway idle read 13 s (504)  <  browser watchdog 26 s
DOCX / whole YAML  API generation 65 s  <  gateway DOCX route 67 s  <  browser download 69 s
asking a change    PostgreSQL lock_timeout 6.5 s  <  browser «ask» 10.4 s  <  gateway 13 s
S3                 one S3 request 39 s  ≤  large change ACK_MAJOR + flex (39 + 13 s by default)
stop of an API     requests in flight 13 s  <  stop_grace_period 20 s (compose and Swarm)
```

`LAYER_MARGIN_MS` (2 s) separates the DOCX layers. A proxy **in front of the gateway** (Nginx Proxy
Manager, a load balancer, Cloudflare) has its own timeout: give it at least `GATEWAY_DOCX_TIMEOUT`
(67 s), or it becomes the first limit of the DOCX download.

## Inventory 

«First limit» is the limit that ends the operation first with the default values.

### Browser (`src/app`)

| Operation | Reference | v0.8.3 | Unit | Where (variable / constant) | First limit with v0.8.3 defaults |
|---|---|---|---|---|---|
| Ordinary request that reads (`send()` without ack) | 20 s | **26 s** | ms | `UI_TIMING.requestTimeoutMs` | the gateway's 13 s idle read (504), then this |
| Confirmation of a small change | 2 s | **2.6 s** (`.env`: 4 s kept) | ms | `ACK_MINOR_MS` → `ACK.minorMs` | this, then the window of asking |
| Confirmation of a large change (plan, restore, files) | 30 s | **39 s** (`.env`: 45 s kept) | ms | `ACK_MAJOR_MS` → `ACK.majorMs` | this (it starts when the body was sent) |
| Window of asking for a change after its confirmation time | 10 s | **13 s** | ms | `OPS_POLL_WINDOW_MS` → `OPS.pollWindowMs` | this |
| Each «ask» or «give up» request of a change | 8 s | **10.4 s** | ms | `OPS.askTimeoutMs` (`app/src/app/ops.ts`) | the PostgreSQL lock wait (6.5 s) answers before |
| Interval between asks | 1 s | 1 s (`.env`: 1.5 s kept) | ms | `OPS_POLL_MS` | — (an interval) |
| `GET /api/ping` | 4 s | **5.2 s** | ms | `CONNECTION.pingTimeoutMs` | this |
| «Lost connection» notice | 30 s | 30 s | ms | `CONNECTION.lostAfterMs` | — (a detection threshold, unchanged) |
| `GET /api/locale-hint` before the first render | 1.5 s | **1.95 s** | ms | `UI_TIMING.localeHintTimeoutMs` | this (the language is then guessed from the device) |
| Each address of `PUBLIC_API_URL` asked «who are you?» before the next one is used (AP2_API_CADENA) | 3 s | **3.9 s** | ms | `API_ROUTE.probeTimeoutMs` (`TIMEOUTS_MS.clientApiProbe`) | this (then the next address of the chain) |
| Service worker: network before the kept copy of a page | 4 s | **5.2 s** | ms | `OFFLINE.navigationTimeoutMs` | this (then the cached page) |
| Download and install of a new service worker | 10 s | **13 s** | ms | `UI_TIMING.serviceWorkerInstallTimeoutMs` | this |
| Start watchdog (offers to try again) | 20 s | **26 s** | ms | `ERRORS.bootWatchdogMs`, `OFFLINE_SYNC.bootWatchdogMs` | the request timeouts above end first or at the same time |
| Start: network check / session check (offline area, AP2_OFFLINE_ABRIR) | 4 s / 8 s | **5.2 s / 10.4 s** | ms | `OFFLINE_SYNC.bootPingTimeoutMs`, `bootSessionTimeoutMs` | the local copy is shown meanwhile |
| Splash: show the site anyway | 20 s | **26 s** | ms | `SPLASH.maxWaitMs` | idem |
| DOCX for an assistant (create / edit) | 20 s (the ordinary request) | **69 s** | ms | `DOCX_GENERATION.clientTimeoutMs` | the API's 65 s generation limit |
| Download of the whole plan as YAML (also the administrator's download of an account, AP2_ADMIN_YAML) | 20 s | **69 s** | ms | `DOCX_GENERATION.clientTimeoutMs` (same budget) | the gateway DOCX route (67 s) |
| Test e-mail or message of the administration (AP2_CORREO_PANEL) | 20 s (the ordinary request) | **29 s** | ms | `MAIL_WAIT.clientTimeoutMs` | the API answers «queued» at 25 s |

### API (`src/backend`)

| Operation | Reference | v0.8.3 | Unit | Where | First limit |
|---|---|---|---|---|---|
| «In progress» (202) answer of a change still running | 8 s | **10.4 s** | ms | `OPS_EARLY_REPLY_MS` → `OPS.earlyReplyMs` | this (below the gateway's 13 s; checked at start) |
| Extra time of a change with an identifier | 10 s | **13 s** | ms | `OPS_FLEX_MS` → `OPS.flexMs` | ACK + this − 0.4 s margin |
| Deadline of a change (transaction, `statement_timeout`) | ACK + flex − 0.4 s | same rule, new values | ms | `services/ack.ts`, `db/util.ts` | this (the change is rolled back) |
| PostgreSQL `lock_timeout` while a change is given up | 5 s | **6.5 s** | ms | `OPS.abandonLockMs` | this |
| One request to S3 | 30 s | **39 s** (`.env` value kept when set) | s | `S3_TIMEOUT_S` → `STORAGE.requestTimeoutS` | this, then 2 retries (150 ms, 600 ms) |
| Health check of S3 | 3 s | **3.9 s** | ms | `STORAGE.healthTimeoutMs` | this |
| SMTP connection / greeting / socket | 10 / 10 / 30 s | **13 / 13 / 39 s** | ms | `MAIL.*TimeoutMs` (the mail settings live in the administration panel) | this |
| Waiting for a test e-mail or a message before answering «queued» | — | **25 s** | ms | `MAIL_WAIT.apiMs` | this (the e-mail stays in the outbox) |
| One request to a push service | 10 s | **13 s** | ms | `NOTIFICATIONS.pushTimeoutMs` | this |
| Requests in flight of a stopping instance | 10 s | **13 s** | ms | `SERVER.shutdownGraceMs` | `stop_grace_period` 20 s |
| DOCX generation (create / edit) | none (bounded by the client 20 s and the gateway 10 s) | **65 s** | ms | `DOCX_GENERATION.timeoutMs` = `DOCX_GENERATION_TIMEOUT_MS` (applied by the Word area) | this |
| Document thumbnails (worker thread) | 10 s | 10 s | ms | `THUMBNAIL.renderTimeoutMs` | — (a processing limit, unchanged) |
| Waiting for the database / storage / migrations at start | 60 × 2 s, 30 × 2 s, 90 × 2 s | unchanged | — | `DATABASE`, `STORAGE`, `bootstrap.ts` | — (start-up waits, not requests) |

### Gateway (`src/gateway`, nginx)

| Directive | Reference | v0.8.3 | Variable (default) | Notes |
|---|---|---|---|---|
| `proxy_read_timeout`, `proxy_send_timeout` | 10 s | **13 s** | `GATEWAY_PROXY_TIMEOUT` (`13s`) | idle time between two reads or writes, not the whole request |
| idem on `/api/docs/`, `/api/plan/yaml` and `/api/admin/users/{id}/plan/yaml` | 10 s | **67 s** | `GATEWAY_DOCX_TIMEOUT` (`67s`) | = 65 s of generation + 2 s |
| idem on `/api/admin/mail` and everything below it | 10 s | **27 s** | `GATEWAY_MAIL_TIMEOUT` (`27s`) | = 25 s of waiting for the mail server + 2 s (a regular expression: a prefix location ending in `/` would answer `/api/admin/mail` itself with a redirect) |
| `proxy_connect_timeout` | 5 s | **6.5 s** | `GATEWAY_CONNECT_TIMEOUT` (`6500ms`) | |
| `client_body_timeout` | 30 s | **39 s** | `GATEWAY_CLIENT_BODY_TIMEOUT` (`39s`) | between two reads of an upload |
| `client_header_timeout` | 15 s | **19.5 s** | `GATEWAY_CLIENT_HEADER_TIMEOUT` (`19500ms`) | |
| `send_timeout` | 60 s | **78 s** | `GATEWAY_SEND_TIMEOUT` (`78s`) | between two writes to the client |
| `keepalive_timeout` | 65 s | 65 s | — | an idle client connection (unchanged; the site server keeps 65 s too) |
| upstream `fail_timeout` | 10 s | 10 s | — | window of the passive health check (unchanged) |

### Containers

| Check | Reference | v0.8.3 | Where |
|---|---|---|---|
| `HEALTHCHECK --timeout` of every image, `healthcheck.timeout` of compose.yml and stack.yml | 5 s | **6.5 s** | Dockerfiles, `compose.yml`, `stack.yml` (`HEALTHCHECK_TIMEOUT`) |
| Intervals, start periods, retries | unchanged | unchanged | idem |

## What the tests prove

- `src/backend/test/timeouts.test.ts`: every v0.8.3 value is the reference × 1.3 (13 s, 26 s, 39 s…); the DOCX
  limit is 65 s = 2.5 × 26 s = 3.25 × 20 s; the layers are ordered; the defaults of the gateway's
  Dockerfile, its template, compose.yml and stack.yml are the ones of shared/config; values set in
  `.env` are kept; an S3 answer after 31 s now arrives and one after 40 s is aborted at 39 s (fake
  clock); `OPS_EARLY_REPLY_MS ≥ GATEWAY_PROXY_TIMEOUT` is warned about at start.
- `src/app/test/timeouts.test.ts`: an ordinary request answered after 21 s arrives and one after 27 s
  is given up at 26 s with a recoverable error; a DOCX generated in 66 s arrives and one that takes
  longer than 69 s is given up.
- `src/app/test/ops.test.ts` keeps covering late, «in progress», lost and retried changes.
- Through the deployed gateway (docs/v0.8.3/reports/infra.md): the DOCX route answers through
  `/api/docs/assistant`, and `nginx -T` shows every value above.
