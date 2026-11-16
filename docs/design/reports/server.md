# Report · server area (API platform, wave 2) — branch `area/server`

Scope: the backend services and routes of the plan, progress, uploads, shares, notes, search, drafts,
timers and reminders; the identity projection and the new tables; the revision/idempotency contract;
the OpenAPI file, the API guide and the contract tests. The routes for the UI are in
`docs/design/contracts/server-api.md` (updated to what is implemented, with a section listing every
difference against the version fixed before the work). The reference for any client is
`docs/api/README.md` + `src/backend/openapi/openapi.yaml`.

**State at the end:** `npm run typecheck` clean; `npm test` green — core 376, i18n 86, backend 421
(baseline 365), app 357 + 1 skipped. `npm audit --omit=dev`: 0 vulnerabilities. No new dependency. No
Docker run. Branch not merged with main (the integrator merges).

## Steps and request items

| ID / item | State | What was done / why not |
| --- | --- | --- |
| Integration points of core | Done | this version `NodeRecord` fields persisted (`node_state.progress_json` JSON; occurrences one row each in `occurrence_results`); `applyDeclaredState` in `applyDeclared`; `validateTransitionCommit` in the write transaction with audit; timer job; XOR occupancy; reservations; closed goal periods; deletions confirmed; raw bytes measured before decoding; `privateSections` exported and merged. |
| REQ_UID_DB (DB side), REQ_INSTANCE_NEW | Done | `plan_elements` (account + uid PK, unique account + kind + key) rewritten in the same transaction as every plan write (diff against the previous revision, full rebuild when `plans.elements_rev` lags). Deferred foreign keys by uid from `node_state`, `line_state`, `tab_lines`, `tabs`, `attachments`, `occurrence_results`, `goal_periods`, `state_audit`, `xor_occupancy`, `timer_jobs`, `search_docs` (TableDef DSL `foreignKeys`, created by the single initial migration and by the start-up repair; `NOT VALID` if old rows break one). A duplicate uid/key → 409 `uid-duplicate`. Rename/move/re-import keep progress (tests). |
| REQ_DB_WRITES, REQ_API_CONTRACT | Done | Strong `ETag "<rev>-<hash>"`, `If-None-Match` → 304, `If-Match` on edits → 412 `precondition-failed`; `params { rev, base }` in `plan-conflict`, `{ version, base }` in `state-conflict`; `X-Op-Id` + request fingerprint (route + body) → 409 `op-mismatch` for another body; the answer of edit / intent / transition / upload apply is stored **in the same transaction** as the change and replayed after a lost response; conflict, transient (503/504/429) and permission (401/403) distinguished; maintenance (503 + Retry-After of the backup barrier) documented. Tests: two service instances (replicas) over one database editing the same step and different steps; failure before commit; response lost after commit. |
| REQ_API_GUIDE | Done (curl lines not executed) | `docs/api/README.md` (base/version, TLS and origins, cookies vs bearer, renewal, devices, formats, revisions, idempotency, conflicts, maintenance, limits, routes, a curl session, uploads, retries) and `src/backend/openapi/openapi.yaml` (OpenAPI 3.1, 39 paths). `openapi.test.ts` checks that every documented route exists and validates 35+ real answers (errors included) against the schemas; `src/backend/openapi/client.mjs` (no dependencies, no app code) runs the whole sequence against a listening test server. Not run against a deployed instance nor from another origin. |
| REQ_SYNC_CONTENT (server) | Done | `GET /api/sync` answers the content revision `rev` with the monotonic `seq`; a gap → `reset: true` (snapshot); device preferences never enter the channel (test). |
| REQ_TIMERS_AUTO | Done | One durable job per timer cycle (`timer_jobs`, key `<uid>:<iteration>` of the core) kept by a write hook in every transaction; sweep on every replica (15 s) claims under the account lock + `FOR UPDATE SKIP LOCKED`, re-evaluates, applies `planTimerCompletion`, audit row (`actor: system`) and change in one commit; re-armed after an undo; rescan of every account at start-up. Tests: two sweepers → one completion; crash before commit → still pending, next sweep completes it; requirement met after the time. |
| REQ_TIMERS_FORCE | Done | Complete early / cancel / undo through `POST /api/state/transition` (`timer`), the same command and lock; a cancelled timer keeps its result when its time comes (test). |
| REQ_MATH_EXPIRY / REQ_RECURRENCE_COMPLETION (storage) | Done | A job per goal period end stores `goal_periods` once (unique row); occurrence results one row per account + step + key. |
| REQ_FORCE_STATE (server) | Done | Preview / commit / audit routes; commit re-validated on the current revision (409 `transition-reconfirm`, `transition-forbidden`, 422 `transition-not-allowed`); audit: actor, rules, reason, effective instant, transition, revision, op id. |
| REQ_BLOCKING_EVAL (server), money | Done | `xor_occupancy` (PK account + group) acquired when a member enters doing and released when it leaves, in the write transaction (409 `exclusive-occupied`, also for writes that skip the engine); rebuilt after uploads/restores. Reservations of a money ledger checked with `reserveFunds` in the transaction (409 `money-insufficient`). Window-based occupancy stays computed by the engine. Timer jobs of steps held back by a block stay pending (due at the known release, else rechecked every `heldRetryMs`) and complete after the release. |
| REQ_RECURRENCE_NOTIFY, REQ_PUSH_SEND | Done (real push services not verified) | `reminder_jobs`: one job per occurrence + rule (`start`) + channel (`push`), recomputed by a write hook (moved occurrence/series → new due instant; cancelled/done occurrence or deleted series → withdrawn); claimed with `FOR UPDATE SKIP LOCKED` + lease; checked again before sending; Web Push with VAPID and a stable topic; 404/410 retire the subscription; transient → same key later with jittered backoff, `failed` after 5; stale (> 30 min) dropped. Payload `url = /?step=<uid>&occurrence=<key>`. the previous version's per-date reminders keep running unchanged. |
| REQ_PUSH_SUBSCRIPTION (server) | Done | One subscription per account + device (`X-Device-Id`), idempotent, rotated endpoint replaces the old one, removed with the device; `GET /api/push/subscriptions`. |
| REQ_LIMIT_YAML, REQ_LIMIT_NGINX (server) | Done | Multipart parser of our own (no dependency) counts bytes as they arrive: past `MAX_UPLOAD_BYTES` (67,108,864) → 413 `upload-too-large` `{ max, file }` before decoding; past `GATEWAY_BODY_MAX` → 413 `request-too-large`; JSON and pasted text use the same byte check. |
| REQ_YAML_PARTS_IMPORT, REQ_YAML_TXT (server) | Done | Core pipeline; all parts validated before any write; the preview stores the validated document (with the uids it assigned) and the apply writes exactly that, in one transaction. |
| REQ_UPDATE_NO_DELETE (server) | Done | `preview.deletions` (explicit `delete:` and elements a whole same-plan file leaves out, with consequences); apply needs every uid in `deletions` (400 `delete-unconfirmed`). |
| REQ_IMPORT_QA (server matrix) | Done (two edges reduced) | 10,000 / 16,384 / 16,385 nodes per file; parts out of order (same manifest as the single file), repeated, missing, truncated, foreign; 64 MiB exactly accepted and + 1 refused by the byte counter; + 1 through HTTP with the real limit; multibyte; revision unchanged after every refusal. The combined-plan edge is tested with `PLAN_STEPS_MAX=100` (same code path, not 1,048,576 real nodes), and the at-limit acceptance through HTTP with `MAX_UPLOAD_BYTES=20000`. |
| REQ_DOCX_VALIDATE_CHANGES | Partial | Canonical manifest by uid/op/field (with titles; paged route), token bound to account + plan + revision + bytes + manifest, `approve` required for `source: assistant`, refused on a changed byte, another revision, another plan, a `private:` section; one transaction. **Not done:** approving a subset of the manifest (the approval is all-or-nothing, deletions one by one). |
| «Descargar un solo YAML» | Done | `GET /api/plan/yaml`: one file of any size, sent in 1 MiB chunks (the text itself is built in memory by `renderYaml`), `plan.YYYY-MM-DD_HH.MM.yaml` (`stamp` or `tz`). |
| «Carga directa de YAML» | Done (server) | Preview/apply usable without the AI flow (multipart or JSON). |
| Private YAML | Partial | Export of share history, notes (active + archived) and object references; re-import never duplicates, never reactivates revoked/expired links, refuses links/notes of another account. Objects: existing attachments get their name and missing catalog reference back (`idOfKey` + `addRef`); an attachment deleted after the export is reported (`private-object-owner-unknown`), not recreated. |
| Shares history, notes archive | Done | Status always present, DELETE retired (404), limit counts active links; archive/restore keep uid and text, idempotent. |
| REQ_SEARCH_INDEX | Done (scale not measured) | `search_docs` per step (normalized in code: no `unaccent` in PGlite) rewritten only where fields changed; attachment names matched at query time (`translate` of accents) so renames/removals are immediate; scoped and re-resolved; ranked; paged. LIKE scans per account: no trigram/GIN index, not measured above a few hundred steps. |
| REQ_DOC_DRAFTS (server) | Done | `assistant_drafts` per account + flow (+ plan), revision, 409 `draft-conflict`, idempotent retry. |
| Remove the YAML mirror and trash | Done | `BackupFiles` deleted; nothing written to `data/`. |
| REQ_TEST_INTEGRATION, REQ_QA_SERVICES (server part) | Partial | Integration through the HTTP API with PGlite (and an in-process second replica). Not run: real PostgreSQL, S3, SMTP, push services, Docker, two hosts. |

## Tests

New files (backend): `server-progress.test.ts` (17), `server-routes.test.ts` (17), `server-limits.test.ts`
(9), `server-writes.test.ts` (6), `server-reminders.test.ts` (6), `openapi.test.ts` (3). Adapted because this version
deliberately changes behaviour: `admin.test.ts` (orphans are now refused by foreign keys), `backup/restore.test.ts`
(the seeded attachment needs its plan element), `upload.test.ts` and `config.test.ts` (`MAX_UPLOAD_BYTES`),
`accounts.test.ts` (64 MiB in `/api/config`; no YAML files in `data/`), `plan.test.ts` (token format, download
name), `shares.test.ts` (no DELETE, history with status), `ops.test.ts` (a retry is the same body; another body
→ `op-mismatch`). Removed: `backups-files.test.ts` (the mirror is gone).

## Configuration and environment

- **New variable:** `MAX_UPLOAD_BYTES` (bytes, default 67108864, 16000–536870912) in `example.env` and `.env`.
  **Removed:** `MAX_UPLOAD_KB`. `GATEWAY_BODY_MAX` (existing) is now also read by the backend (its copy of the
  transport limit).
- Tunables: `shared/config/src/platform.ts` (`PLATFORM.timers`, `reminders`, `proposals`, `search`, `drafts`).
  Removed from `shared/config/src/server.ts`: `SERVER.yamlUploadMaxKb`, `SERVER.yamlBackupDebounceMs`,
  `FILES.userBackup`, `FILES.trashDir`.
- Tables: `plan_elements`, `occurrence_results`, `goal_periods`, `state_audit`, `xor_occupancy`, `timer_jobs`,
  `reminder_jobs`, `plan_proposals`, `search_docs`, `assistant_drafts`; columns `node_state.progress_json`,
  `plans.elements_rev`, `operations.fingerprint`, `notes.archived_at`, `push_subscriptions.device_uuid`.
- Error codes: `PLATFORM_ERROR_CODES` (`shared/core/src/platform.ts`), sentences in five locales
  (`messages/areas/server.ts` → `serverErrors`, one spread line per locale file).

## Endpoints (new or changed)

`POST /api/plan/upload/preview` (multipart), `GET /api/plan/upload/changes`, `POST /api/plan/upload/apply`
(token only, `deletions`, `approve`), `GET /api/plan/yaml` (`private`, `stamp`, `tz`), `POST
/api/state/transition/preview`, `POST /api/state/transition`, `GET /api/state/:uid/audit`, `GET /api/search`,
`GET|PUT /api/drafts/:flow`, `POST /api/notes/:uid/archive|restore`, `GET /api/notes?archived=1`, `GET
/api/shares` (status), `GET /api/push/subscriptions`; ETag/If-Match on `/api/plan` and `/api/plan/edit`;
`rev` in `/api/sync`. Retired: `DELETE /api/shares/:id`.

## Edits outside the area (minimal)

`db/schema.ts`, `db/ddl.ts`, `db/migrations.ts`, `db/migrator.ts` (foreign keys), `db/opScope.ts`
(`keepOpResult`), `config/env.ts`, `wiring.ts`, `http/context.ts`, `http/app.ts` (routes, CORS headers),
`http/routes/account.ts` (push), `http/routes/admin.ts` and `cli/commands.ts` (mirror removed),
`services/devices.ts` (subscriptions removed with a device), `services/notifications.ts` (per-device
subscriptions, `deliver`), `shared/core/src/{api,platform,index}.ts`, `shared/config/src/{server,platform,index}.ts`,
the five `messages/<locale>.ts` (one line), `example.env`, `.env`.

## Integration points for other areas

- **App (flows/views/editor):** the contract changes listed at the end of `docs/design/contracts/server-api.md`
  (deletions by uid, `approve`, manifest + paging, transition routes, `stamp`, ETag). The app's current
  `uploadApply` still sends the files: accepted only when byte-identical.
- **App / offline (service worker):** reminders open `/?step=<uid>&occurrence=<key>`; the app should read
  `occurrence`. Forced transitions need the connection (not queued offline).
- **Confirmed by the UI engineers:** flows uses multipart preview, apply with `deletions` + `approve`, the
  changes paging and `?stamp=`; editor uses `POST /api/state/transition` (+ preview on `transition-reconfirm`);
  views uses `GET /api/search` as implemented. Flows still subscribes to push without `X-Device-Id` (accepted:
  the subscription is then identified by its endpoint only, as before; sending the header gives one per device).
- **Backup:** a restore switches in tables without foreign keys; the start-up repair adds them again (`NOT VALID`
  when old rows would break them). `plan_proposals` holds validated documents for 30 min (replicated like any table).
- **Infra:** document `MAX_UPLOAD_BYTES` instead of `MAX_UPLOAD_KB` wherever infra docs mention it.

## Known limitations and not verified

- PGlite runs one connection: concurrent tests are interleavings; row locks, `SKIP LOCKED` and deferred
  foreign keys behave as PostgreSQL but true parallel transactions on two hosts were not run.
- Each write of a plan with timers/series evaluates the plan once more (hooks); not measured on very large plans.
- Search uses LIKE scans per account (no trigram index); the YAML download builds the whole text in memory.
- Not verified: real push services (FCM, APNs, Mozilla), a deployed API, a cross-origin browser client, Docker.
