# Action Plan v0.8.3 · delivery report

This report closes the implementation of v0.8.3. It lists every item of the owner's request with its
status, the tests that were run (and where), and what could not be verified here. The 196 `AP2_*`
steps of the specification are traced one by one in [`TRACEABILITY.md`](TRACEABILITY.md); each area
has its own report in [`reports/`](reports/) and the contracts between areas are in
[`contracts/`](contracts/).

Status words: **Done** (implemented and covered by automated tests), **Partial** (implemented in
part, or the part that needs a real browser, device or external service is not verified),
**Not done**, **Deployment** (the phase after this delivery: never marked as done here).

## v0.8.3 (12 November 2026, the owner's third request)

A new deployment: the schema of the files and of the database may change, nothing is migrated.

| Item | Status | Where / how it was checked |
| --- | --- | --- |
| Every version (v0.8.0, v0.8.1, v0.8.2, the file format 8 and their equivalents) becomes v0.8.3, the schema included | Done | Packages, lock file, images (`action-plan-<service>:0.8.3`), documents, texts and paths (`docs/v0.8.3/`). The file format is the version of the application written as text: `FORMAT_VERSION = '0.8.3'`, every file starts with `format: 0.8.3` (YAML reads it as a string), the JSON Schema says `"enum": ["0.8.3"]` (regenerated), another value is refused with `format-unsupported` naming both versions. The same text in the offline protocol (`formatVersion`), the database dump (`version: "0.8.3"`) and the key of the advisory locks of the backup («PL83»). `shared/core/test/format.test.ts`, `loader.test.ts`, `parts.test.ts`, `backend/test/offline.test.ts`, `openapi.test.ts`; a sweep of the delivery finds no other version |
| «Tablero → Kanban» and «Tablero → Por línea» as two independent elements of the side bar: Kanban and Tablero | Done | Two views (`DEVICE_VIEWS`: diagram, kanban, board, calendar): `KanbanBoard` and `BoardView` (the board by line, without inner tabs). Each keeps its own memory per plan tab and device (`kanban.column`, `board.filter`/`lane`). Shortcuts follow the side bar: Alt+1 diagram, Alt+2 Kanban (opens on «Haciendo»), Alt+3 board, Alt+4 calendar. Phones: the bottom bar has the four views around «+» (the Steps panel stays in the menu). Texts in the five languages. `app/test/views-shell.test.ts`, `offline-device.test.ts`, `shared/i18n` suites |
| The owner's `.env` adapted: every setting documented (what it does, who reads it, default, examples), new and old variables checked | Done | Delivered apart (never in the zip). The 124 settings of v0.8.3 are the same as in the owner's copy (none added or retired); only `IMAGE_TAG` changes to 0.8.3. `backend/test/env-inventory.test.ts` passes with it as `.env`; `docker compose config` of `compose.yml` and `stack.yml` with it |
| `example.env` instead of `template.env`, made from that `.env` | Done | The same blocks with generic values and `change-this` credentials; `env-inventory.test.ts` reads it (and the `##` conventions); every reference renamed |
| READMEs adapted | Done | `README.md` (what is new, views, shortcuts, settings), `src/data/README.md` (format 0.8.3), `docs/api/README.md` |
| Final code in a zip | Done | `Action-Plan-v0.8.3.zip` |

## Fix of 12 November 2026: the mail settings of the administration

- Symptom (an installation behind a proxy with TLS): the mail panel said the settings could not be
  loaded («the service is not available»); the browser had blocked `http://<host>:8080/api/admin/mail/`
  (Content-Security-Policy, and an http address from a page on https).
- Cause: the gateway gave the mail routes their own timeout with `location ^~ /api/admin/mail/`. Under
  a prefix location that ends in «/», nginx answers the address without it (`/api/admin/mail`, which
  reads and saves the settings) with a 301 to the address with it, written with the gateway's own
  scheme and port and without `API_BASE_PATH` (already rewritten to `/api/`); the API has no route
  `/api/admin/mail/` anyway. Not the `.env`: it happened with any `API_BASE_PATH`. The addresses below
  it (test e-mail, verification, outbox, messages) were not redirected.
- Fix: a regular expression under `location ^~ /api/` (`~ ^/api/admin/mail(/|$)`, the same 27 s) and
  `absolute_redirect off`, so a redirect nginx makes by itself never names its own port or scheme.
  `backend/test/gateway.test.ts` fails with the old template: no route of the API may be the address
  of a prefix location without its final «/», and every mail route gets `GATEWAY_MAIL_TIMEOUT`.
- Deployment: only the image of the gateway changes.

## Revision of 12 November 2026 (the owner's second request)

A new deployment with no link to earlier installations. The identifiers in the first column are the
ones the code comments use for these items.

| Item | Status | Where / how it was checked |
| --- | --- | --- |
| Turn 1: the reconciliation hello no longer loops on 409; request / structure of the assistant document up to 1,000,000 / 500,000 characters; the Word embeds the whole YAML (up to 20 MiB) | Done | `backend/test/offline.test.ts`, `docs*.test.ts` (offline and server suites run in the image) |
| Version 0.8.3 everywhere (packages, images, documents, texts) | Done | grep of the delivery: no other version left (a «V8» is only the JavaScript engine of the coverage tool, an item of the checklist for assistants or a key of an example step) |
| United Kingdom flag for English | Done | `app/src/i18n/flags.tsx` |
| `AP2_API_CADENA`: the API at several verified addresses, with a fallback chain | Done (not tried in a real browser across origins) | `PUBLIC_API_URL` list, `GET /api/instance` (identity + HMAC proof), Bearer session on other origins, media keys; `backend/test/api-addresses.test.ts`, `app/test/serve.test.ts`, `app/src/app/endpoint.ts` |
| `AP2_API_RUTA`: the path of the API only in `.env` (`API_BASE_PATH`) | Done | gateway rewrite and 404 for `/api/` (rendered for `/api/` and `/api/beta/v1.2/`; `nginx -t` runs in the gateway image), site server, app, OpenAPI |
| `AP2_RED_PANEL`: allowed hosts, addresses of the API and CORS origins editable in the administration | Done | `GET/PUT /api/admin/network`; server tests run in the image |
| CORS `*` allowed (credentials only for exact origins) | Done | `CORS_ORIGINS=*` default |
| Backup: only committed transactions; rebuilt only by turning it off and on; off by default | Done | `backend/src/backup/*` (`ensureState` starts `disabled`); backup suites run in the image and against real PostgreSQL (`npm run test:docker`) |
| `AP2_LOG_RODANTE`: rolling log, 700 per account, 1000 of the administration + 200 per account shown together (all in `.env`) | Done | `ACTIVITY_LOG_*`, `services/audit.ts` |
| `AP2_ADMIN_YAML`: the administrator downloads the YAML of any account without asking it | Done | `GET /api/admin/users/{id}/plan/yaml` (logged; gateway route with the DOCX timeout) |
| Example plans per language (es, en, pt) | Done (translations not reviewed by native speakers) | `src/data/examples/<language>/`, 39 `prompt.docx`; `docs-prompts.test.ts` (40 passed), core `examples.test.ts`, `loader.test.ts` |
| `AP2_PORTADA_IDIOMA`: home page in the visitor's language, changeable; `SITE_NAME_<LANGUAGE>` | Done (not checked visually) | site server metadata per language; `app/test/serve.test.ts` |
| Larger, floating «See how it works» hint | Done (not checked visually) | `app/src/views/auth/landing.css` |
| `AP2_CARGA_FLUIDA`: the browser stays responsive with many nodes | Done (measured in Node, not in a browser) | sliced layout (`layoutDiagramSliced`, 12 ms slices from 300 steps), identical layouts to the previous code on every example; longest uninterrupted segment about 84 ms on a synthetic plan of 8000 steps |
| `example.env` with at least two examples (or every value) per variable; the owner's `.env` adapted apart (not in the delivery) | Done | `backend/test/env-inventory.test.ts` (8 passed): every read variable documented, nothing unknown, example credentials are placeholders, `.env` ⊇ base case and ⊆ documented settings |
| The reviewed findings 1–22 | Done, except 7 and 14 | Fixed without lowering any data limit. For 7 (a pending import) and 14 (updating private sections / deleting) no defect was found from their description, so nothing was changed there |
| `README.md` ready for GitHub, `.gitignore` (`.env`, `s3/` contents, `node_modules`, `coverage`, `dist`) | Done | root of the delivery |

Checked for this revision in a Linux sandbox without network and without a Docker daemon:

- Typecheck of the five workspaces: no new error (Kysely, Fastify and PGlite are replaced by type
  stubs there).
- shared/core 418 passed; shared/i18n 86 passed; backend: every test file that runs without a
  database passed (173 tests, `env-inventory`, `docs*`, `api-addresses`, `s3`, `timeouts`…); app: 351
  passed, and `serve.test.ts` passes on its own (7 of 7).
- `docker compose config` of `compose.yml` and `stack.yml` with `.env` and with `example.env`; the
  gateway template rendered by `12-gateway-key.envsh` for two values of `API_BASE_PATH` with nothing
  left unresolved.
- **Not run here** (they run in the test stage of each image when it is built, and in the throw-away
  stack): the 26 backend files that need the database and the HTTP server, 12 app files that need
  `vi.mock` or IndexedDB, `nginx -t`, `npm run test:docker`, Playwright.
- Found by the owner's first run (`npm test`) and fixed: a test still expected «v0.8.3» in the message
  of a retired engine; two schemas of `openapi.yaml` had been written twice (the activity log reused
  the names of the audit of a step), now `ActivityEntry` / `AdminActivityResponse`, with a test that
  refuses duplicate keys and broken `$ref`; the 39 `prompt.docx` were written here by another deflate
  library, so the test now compares their entries uncompressed (the same document) instead of the
  compressed bytes; and the check of `.env` only refuses names `example.env` does not document (an
  installation may leave out a setting with a default, such as `API_BASE_PATH`).

## Dead code removed (12 November 2026)

The owner asked to remove the code nothing uses, without changing what the program does. Method:
one TypeScript program with every workspace (sources, tests, scripts, configuration files, e2e and
the `.mjs` files), «find all references» on every export of every module that is not a test, then
the same on the members of exported objects and classes. Something was removed only when nothing
referenced it, tests included; the members of an object only when every use of that object is a
plain `object.member` (no spread, `[key]`, `Object.keys`, argument or `typeof` that could reach a
member by name); every name was also searched as text in the whole repository (HTML, CSS, Docker,
YAML, Markdown). Repeated until a new pass found nothing.

- Removed: 92 exports nobody imported (functions, constants and types; for example
  `account.changePassword`, `edits.deleteLine`/`deleteStep`, `errors.startBootWatchdog`, the unused
  request types of `api.ts`), 3 modules (`views/diagram/useLaneFactors.ts`, the Mermaid export
  `shared/core/src/export/mermaid.ts`, `shared/config/src/seo.ts`), 41 configuration values nobody
  read (several mirror constants the site server, the CSS or `RATE_LIMITS` define themselves) and
  5 methods of classes (`Avatars.infoOf/infoOfAll/revOf`, `MailSettings.secretsAvailable`,
  `StorageCatalog.isKind`); then what only that code used (imports, the listeners of the undo store
  that nobody subscribed to, the source of the language that nobody read). About 730 lines.
- Kept on purpose: default exports loaded with `React.lazy` or by Vite, React lifecycle methods,
  code used only by tests (67 exports, the test hooks among them), the messages of the five
  languages and the CSS (not analysed), and every script run by hand or by `npm run`.
- Versions: moved to 0.8.3 by the owner's third request (below), the format of the files included.

## Owner's request

| Item | Status | Where / how it was checked |
| --- | --- | --- |
| Implementation of v0.8.3 following the instructions (modular, extensible, loosely coupled) | Done / Partial per step | `TRACEABILITY.md` (134 Done, 44 Partial, 1 Not done, 3 Owner, 14 Deployment) |
| Tests green, edge cases and error handling | Done | host: typecheck + 1,600+ tests; Docker: the same suites in the test stage of each image + real PostgreSQL/S3 (`npm run test:docker`) |
| Automatic Kanban of what I am doing now, with a hotkey | Done | To do · Doing · Done; since v0.8.3 a view of its own in the side bar (Kanban, next to Tablero), Alt+2 (rebindable); `app/test/views-shell.test.ts`, `app/test/views-kanban.test.ts` |
| Ctrl/⌘-click selects several nodes and completes them together; no key-map hint while a node is selected; not on phones | Done | `app/test/diagram-*.test.ts` (selection, bulk completion, key-map gesture) |
| Escape deselects (desktop) | Done | same suites |
| Remove the moving marks of the lines | Done | tracks are static; `FLOW_FX` and its drawing removed |
| Languages: Español (Spain flag) es-CL, English (United Kingdom flag) en-GB, Português (Portugal flag) pt-BR, Français (France flag) fr-CA, others in American English en-US; regional variants | Done (not reviewed by native speakers) | `shared/config/src/locales.ts`; regional rules enforced by `shared/i18n/test/regional.test.ts` |
| One AI flow from a robot button in the sidebar (replace or edit); direct YAML operations in Options | Done | `docs/v0.8.3/reports/flows.md` |
| The whole plan visible without connection (UI, resources, full copy per account; browser and PWA, phone and desktop) | Done (real devices not verified) | IndexedDB copy + service worker; unit/integration tests; Playwright smoke spec «opens again without network» |
| MED privacy check as a whole word | Done | `backend/test/shares.test.ts` (the suite passes) |
| Default timeouts ×1.30 in frontend, API, gateway, reverse proxy and S3; explicit `.env` values kept | Done | `shared/config/src/timeouts.ts`, `docs/timeouts.md`, `backend/test/timeouts.test.ts`; `.env` keeps `ACK_MINOR_MS=4000`, `ACK_MAJOR_MS=45000`, `OPS_POLL_MS=1500` |
| «Volver a intentar» after a failed edit, never applied twice | Done | retry checks the receipt of the first request (`GET /api/ops/:id`) |
| One DOCX per AI operation (replace / edit), any plan size | Done | streaming writer; 16,384 nodes: +24 MB, 100,000 nodes: +110 MB of memory (`docs/v0.8.3/reports/docx.md`) |
| One complete YAML download from Options (also above the parts threshold) | Done | `GET /api/plan/yaml` streams one file |
| Direct YAML upload and validation in Options | Done | multipart upload with byte counting, preview, deletions confirmed by uid |
| Refresh the plan when the server is reachable again (keep the last usable copy on failure) | Done | offline area |
| Part 0 of the Word in the user's language (replace and edit) | Done | five locales; `backend/test/docs*.test.ts` |
| DOCX generation limit 3.25 × the original (2.5 × the adjusted timeout) | Done | `DOCX_GENERATION_TIMEOUT_MS` 65 s; gateway 67 s; browser 69 s |
| Complete, commented environment template | Done | `example.env` at the root (one documented block per variable, made the same way as the owner's `.env`) + `backend/test/env-inventory.test.ts` |
| Classify events: failed, cancelled, off route, time conflict, doing, done, to do, waiting — the same in every view | Done | `shared/core` `classifyNode`; board, calendar, steps, legend, diagram |
| Steps panel: leave out events blocked for more than three days; available again when they can be done | Done | views area |
| Complete an available task from its node's circle | Done | diagram area |
| Labels visible and legible when zooming further out | Done (not checked visually) | one large title per step below zoom 0.42, down to 0.14 |
| Reassign shortcuts in Settings, detect conflicts, show the current keys in the help | Done | Settings → Shortcuts; key map built from the registry |
| PNG export with a completely opaque background, margins included | Done | pixel-buffer test in light and dark |
| Shared links: keep and list active, expired and revoked; copy and revoke; history | Done | server + flows |
| Archive and restore standalone notes, keeping text and identity | Done | server + flows |
| Private YAML with share history, notes (active and archived) and authorised S3 references | Done | `GET /api/plan/yaml?private=1` |
| Re-import without duplicates, lost links or reactivated revoked/expired links | Done (an attachment deleted after the export is reported, not recreated) | `mergePrivateSections` + server tests |
| One DOCX per operation written section by section, base YAML complete on edits | Done | same as above; D.1 equals `GET /api/plan/yaml` (test) |
| Only Part C (incl. its structure section) authorises changes; the base YAML is data | Done | random per-document markers; injection QA against the real API |
| Schema of v0.8.3 | Done | `format: 0.8.3`, `data/schema/tasks.schema.json`, `data/README.md` |
| Delivery layout: `compose.yml`, `example.env` (copied to `.env`), `src/<container>` with its Dockerfile, `s3` | Done | see the root README |

## Tests run for this delivery

On this machine (macOS, Node 24.13):

- `npm run typecheck` (five workspaces): clean.
- `npm test`: shared/core 379, shared/i18n 86, backend 496, app 644 (+1 benchmark skipped).
- The same suite with `TZ=UTC` (the time zone of the images): green.

In Docker (each image runs its tests before it is built; a failing test produces no image):

- `docker compose build backend app gateway s3` of this revision, from the project folder:
  - **backend** test stage: typecheck; coverage of shared/core 379, shared/i18n 86, backend 488
    (8 skipped: tests that read files outside the build context, such as `example.env` and
    `compose.yml`, run on the host); then `npm run test:docker` against two real PostgreSQL 18
    servers and versitygw started inside the stage: 13 passed. Only then the separate build step.
  - **app** test stage: typecheck; coverage of shared/core, shared/i18n and app (644 passed).
  - **gateway**: the template rendered as at start, `worker_connections 768;` and
    `client_max_body_size 134217728;` asserted, `nginx -t` passed.
  - **s3**: versitygw started with throw-away folders and answered its health check.
- Barrier: twice during this integration a test failed only inside the image (see below) and
  **no image was produced** until it was fixed.
- Throw-away stack `ape2e` (2 API replicas, PostgreSQL, versitygw, the final images):
  - Playwright 1.65.0, **Chromium and Firefox: 8 of 8 passed** — sign-in and the diagram; the app
    opening again from the service worker without network; **the plan visible without network**
    after a connected load (AP2_OFFLINE_ABRIR); `/shr/{token}` opened directly, reloaded and revoked.
    WebKit was not run (it stopped answering the automation in the infra engineer's runs: recorded
    as a limitation).
  - Smoke tests (`src/backend/test-docker/smoke/stack.mjs`): **20 of 20 checks passed** — gateway and
    API health, the page and its API origin, sign-in, the plan, a change with an identifier, an
    upload to S3 and its download, a shared link opened directly and reloaded, its public read API,
    410 when revoked, 404 when unknown, the gateway's 413 at 134,217,729 bytes while exactly
    134,217,728 pass, and the API's own 413 for a YAML over 67,108,864 bytes.
  - `nginx -T` of the running gateway: `worker_connections 768`, `client_max_body_size 134217728`,
    `proxy_read_timeout 13s` (67 s on the Word route); open-file limit of the container 1,048,576.
  - The stack and its own volumes were removed afterwards.

Two defects were found only by the Docker test stage and fixed: the format manual
(`data/README.md`) did not enter the build context, and the ZIP entry times of the Word depended on
the server's time zone (the committed example prompts differed byte for byte in UTC).

## Not verified here (needs real browsers, devices or services)

- The app on real phones, tablets and the installed PWA (iPhone home screen, Android launchers),
  including touch gestures, the virtual keyboard and safe areas.
- The home-screen icon switching light/dark on iPhone (protocol in `docs/pwa.md`) and push
  notifications on devices (`docs/push.md`).
- Real e-mail through SMTP2Go (the mail panel, its verification and the outbox are tested with a
  local SMTP sink).
- AWS S3 / MinIO / R2 (tested with the bundled versitygw and fakes).
- Multi-host Swarm failover and a redundant entrance (the stack file and the guide are delivered).
- Visual review of every screen in the five languages, light and dark, 1×/2×.
- Opening the generated Word documents in Microsoft Word or LibreOffice (they are read back by an
  independent DOCX reader in the tests).

## Known limitations

- Recurrences, n-of-m goals and retry loops are kept when a step is edited but cannot be edited in
  the node editor (they come from the YAML).
- The approval of an assistant's proposal covers its whole manifest (no partial approval).
- Search scans the texts of the account without a database index (fine for one person's plan;
  not measured on very large plans).
- PGlite runs the concurrency tests interleaved on one connection; the real-PostgreSQL suite covers
  the backup's commit ordering and the write barrier.
- The landing page shows drawings made from the app's shapes, not screenshots of a demo account.

## Deployment (not done here, owner rule 12)

`AP2_ITER_CREAR` … `AP2_FIN`: creating the LXC 15171 (10.0.15.171/19, gateway 10.0.0.1, 30 GB,
2 GB RAM, 2 cores), copying and building there, the new PostgreSQL and S3, the reverse proxy for
`plan.ljg.cl` with `/shr/{token}`, autostart, and removing `shr.plan.ljg.cl` from Cloudflare and its
certificate are the next phase. `docs/operation.md` describes the commands.
