# Action Plan v8 — source inspection and remaining acceptance work

**Baseline:** `Action-Plan-v0.8.0-alpha.5.zip` (the user-supplied build prior to build.2). This archive preserves the four earlier P1 source fixes and adds assistant drafts and multilingual suggestions. This document describes source evidence only; it is not a production release certification.

**Precedence:** the attached `instrucciones(5).md` and `prompt(3).md` specify desired v8 behavior. Where one instruction restricts language count to three and another requires fr-CA and existing regional differences, build.2 follows the user’s newer decision to choose the more permissive secure behavior, exposing all 14 supported locales without changing access controls. A new PostgreSQL/S3 installation is the intended deployment; legacy migrations are not required.

## Scope and source changes in this revision

### Four blocking P1 findings

1. **Old password-reset links remain valid after a credential change.** `api/src/services/accounts.ts` now locks the user row and deletes all outstanding reset rows in the *same transaction* when the user or administrator changes the password or recovery email. Reset-link issuance also takes the user lock so an in-flight issuance cannot race past an invalidation. Successful redemption consumes all outstanding links. `api/test/reset-invalidation.test.ts` covers self-service password/email changes, administrator password/email changes, and multiple links.
2. **Offline recovery skips a later conflict.** In `web/src/app/offlineProgress.ts`, recovering a committed `applied` receipt by inspecting a fresh plan can no longer rebase other offline queue entries onto that newer head. When entries remain, the confirmed first entry is removed and the remainder is kept behind the original base and marked for review. This prevents automatic application across an unproven intervening change. `web/test/offline-progress.test.ts` contains a two-entry recovery regression with an intervening plan edit. This is deliberately conservative: it requires manual review even when an unrelated change would have been safe.
3. **Signed private backup broken by nonbreaking spaces.** `api/src/services/privatePlan.ts` now base64url-encodes the serialized private payload *before* computing the HMAC, signs and verifies that encoded string and then decodes JSON. The YAML input normalizer cannot modify bytes inside the encoded payload. `api/test/private-backup-normalization.test.ts` covers U+00A0 and U+202F preservation on export/import/restore. This v8 instance does not need to accept the previous raw-JSON private-backup signature format.
4. **Bulk selection repeats a full-plan evaluation for each selected node.** `api/src/services/plans.ts` now reuses an evaluation for independent components; `api/src/services/selectionWork.ts` conservatively links ordinary, conditional blocking and date-relative dependencies. The endpoint checks the deadline between writes and evaluates at most 8,000,000 total full-plan node visits in one request, rolling back if this budget is exceeded. `api/test/selection.test.ts` covers transactional rollback after an expired deadline and successful subsequent writes. `api/test/selection-work.test.ts` covers implicit dependencies and a 5,001-step independent fixture; `api/test/selection-large.test.ts` additionally exercises the live PGlite API with 5,001 steps, 100 independent selections, a time bound and lock release after expiration. **Limitation:** this avoids unbounded reevaluation, but connected selections can be refused with `selection-too-complex`; it does not yet guarantee completing 3,000 chained actions on a 1,048,576-node plan in one request. A measured incremental dependency evaluator is needed for that scale target.

### Quality gates

- Both runtime Dockerfiles already condition production image builds on test and typecheck stages. `api/test` and `web/test` now contain additional cases for the findings above.
- `format: 8`, 64-character UID validation, 16,384 declarations per YAML file, 1,048,576 expanded steps, 64 MiB combined YAML, the 128 MiB gateway body setting, and Nginx `worker_connections 768` appear in the source. This is **not** evidence that all exact limits have been met through the gateway.
- The supplied v8 bundle contains `example.env` and 14 runtime UI locales. The primary selector lists Spanish (Spain flag), English (England flag), Portuguese (Brazil flag), and Canadian French (France flag), and the other ten regional variants appear under **Other languages**. This implements the more permissive reading of the conflicting locale requirements, not the literal requirement of exactly three packaged locales.

## Build.2 additions: assistant request drafts and localized suggestions

- `api/src/services/assistantDrafts.ts`, `api/src/http/routes/assistantDrafts.ts` and the new `assistant_drafts` PostgreSQL table provide per-account creation and per-account/per-plan modification drafts. The API validates scope, lengths and optimistic revisions; it rejects stale writes without overwriting a concurrent confirmed draft. Deleting an account removes its drafts. These routes are authenticated and share the normal idempotent operation mechanism. New tests: `api/test/assistant-drafts.test.ts`.
- `web/src/app/offline.ts` keeps local drafts in their own account-authorized IndexedDB store, distinct from snapshots and pending progress. Automatic session expiry does not delete them; explicit logout clears the current account's drafts. Local writes compare timestamps to avoid accepting a delayed stale write.
- `web/src/app/assistantDraft.ts` restores locally saved text before exposing the editor, synchronizes to the server while authenticated, and presents an explicit choice if the confirmed server revision has changed. The dialog no longer loses drafts on close and uses the user's actual text for the generated DOCX. The request sanitizer preserves significant whitespace, line breaks, nonbreaking spaces and wording while removing dangerous controls.
- `web/src/views/dialogs/assistantSuggestions.ts` provides 20 unique creation and 20 modification placeholders for each of the 14 offered locales. A direct runtime assertion checked the number and uniqueness of all 560 strings; a Vitest test was added but not executed in this environment. Regional variants reuse the same-language example lists where appropriate.
- The default three language options, fr-CA and existing regional translations remain accessible; all 14 locale message factories now include the draft feedback and conflict message. A runtime shape check compared **1,900 message paths** in each locale to the English baseline with no differences. This check is not a typecheck or a full browser translation audit.

**Known limitations of these additions:** the tests have not run against a real server/browser; the local offline draft mechanism does not yet prove multi-tab conflicting edits with a real IndexedDB implementation; browser restart, session refresh and round-trip DOCX behavior require E2E evidence. Draft requests are not the same as fully supported offline edits to the underlying plan.

## Features not implemented to the required v8 contract

**These are substantive missing features, not merely unexecuted tests:**

| Requirement IDs | What remains absent |
| --- | --- |
| `AP2_BACKUP_SYNC`, `AP2_BACKUP_RESTAURAR`, `AP2_BACKUP_RECLONAR`, `AP2_BACKUP_ALERTAS`, `AP2_BACKUP_CORREO`, `AP2_BACKUP_TOGGLE` | Code for PostgreSQL native logical replication, five-second observed-idle scheduling, candidate recloning, offline guarded restore, admin controls and six-hour verified-mail alerts is included. Real primary/subscriber integration and restoration are **not tested here**; restore is operator-driven, not an online admin-panel operation. SMTP has at-most-once attempts to avoid duplicates during ambiguous SMTP outcomes. Runbook: docs/POSTGRES_BACKUP.md |
| `AP2_REPLICAS`, `AP2_ENTRADA_REDUNDANTE` | The provided single-host Compose deployment is not a multi-host orchestrated service with redundant externally tested ingress and host-failure tolerance |
| `AP2_DEC_DESCARTAR_MODELO`, `AP2_DEC_DESCARTAR_UI`, `AP2_DEC_RUTAS_MODELO`, `AP2_DEC_RUTAS_UI` | **Implemented in this revision, acceptance pending:** option UIDs, multi-route model, reversible discards, PostgreSQL migration, API, YAML round-trip, editor, wizard and UI. See [DECISION_ROUTES.md](DECISION_ROUTES.md). |
| `AP2_BLOQUEO_MODELO`, `AP2_BLOQUEO_EVAL`, `AP2_BLOQUEO_UI`, `AP2_BLOQUEO_QA` | **Code implemented; acceptance pending**: see `docs/EVENT_BLOCKING_XOR.md`. Unit and API tests are included but were not executed in this environment. Real PostgreSQL concurrency, device synchronization and UI tests remain to be verified. |
| `AP2_MATH_CUENTAS`, `AP2_MATH_CADUCIDAD`, `AP2_PARCIAL_MODELO`, `AP2_DINERO_MODELO`, `AP2_DINERO_CONTROLES` | Full n-of-m goals, period closure, typed partial thresholds, exact money available/reserved/paid, and matching sliders/editor are absent |
| `AP2_SUBOBJ_MODELO`, `AP2_SUBOBJ_EDITOR`, `AP2_SUBOBJ_VISTA`, `AP2_SUBOBJ_QA` | Arbitrary-depth UID-stable nested boxes, validated containment, navigation and editing in both modes are absent |
| `AP2_EDITOR_BASE`, `AP2_EDITOR_SIMPLE`, `AP2_EDITOR_AVANZADO`, `AP2_EDITOR_AJUSTE`, `AP2_EDITOR_QA` | Existing wizard and node editor are not two equivalent configurable presentations of one complete draft/model for all new schema fields |
| `AP2_CORREO_PANEL`, `AP2_CORREO_VERIFICAR`, `AP2_CORREO_MENSAJES` | SMTP is configured by environment, not through an admin-controlled, revision-verified SMTP panel with test code and personalized messaging |
| `AP2_AVATAR_SUBIR`, `AP2_AVATAR_ALTA`, `AP2_AVATAR_AJUSTES`, `AP2_AVATAR_REEMPLAZAR` | Complete avatar upload, storage, profile association, safe replace/removal and registration UI are missing |

The requirement matrix `docs/V8_REQUIREMENTS.csv` contains **196 rows** with these substantiated gaps marked `NOT_IMPLEMENTED`. Rows without requirement-specific evidence remain `NOT_VERIFIED`, rather than being optimistically marked complete. `NOT_EXECUTED` denotes acceptance work requiring deployed infrastructure or devices. `PARTIAL` denotes source functionality that does not yet prove every specified guarantee.

## Important unverified acceptance areas

- Offline cold-start in an actually installed iOS/Android PWA, cross-tab coordination, recovery exactly at six hours, and editing fields offline beyond supported progress commands.
- Bulk import/export at exactly the 16,384/16,385 per-file and 1,048,576/1,048,577 combined-node boundaries, and 64 MiB/128 MiB HTTP transport boundaries.
- 5,001+ *visible* diagram nodes, independent memory/latency baseline and incremental rendering, browser E2E interactions, date/currency sliders, advanced editor parity.
- S3 transactional consistency, avatar lifecycle, real SMTP provider verification and recipient notifications, physical-device PWA icons and closed-app push.
- Two API replicas running against real PostgreSQL/S3, failure before/after commit, crash recovery, test/build gates under a fresh Docker build, external API clients.
- The specified Proxmox LXC `15171`, DNS/TLS/proxy changes, production deployment and final task `AP2_FIN`: these actions are **not performed**.

## Verification actually run in this environment

- TypeScript/TSX *syntax-only* transpilation of all 369 source and test files using the installed TypeScript compiler: passed. This does **not** check symbols or types.
- `node scripts/check-doc-links.mjs`: passed.
- `node scripts/check-env-example.mjs`: passed.
- `npm ci --offline` could not install `yaml@2.9.1` from the available npm cache. npm registry access is unavailable; as a result, **full `npm run typecheck`, Vitest, coverage, `npm audit`, Docker and system/device tests have not been executed** on this revised archive.
- The project ZIP is checked for archive integrity and expected source files, and excludes transient `node_modules`, `dist`, and `coverage` directories. The included example `.env` has mode `0600`; replace its placeholder credentials before use.

No missing subsystem is declared implemented or passed because of a simulated or static result. The state of `AP2_FIN` must remain pending.

## Reproduction commands

```sh
cd App
npm ci
npm run check:docs
npm run typecheck
npm test -w api -- reset-invalidation.test.ts private-backup-normalization.test.ts selection-work.test.ts selection.test.ts selection-large.test.ts assistant-drafts.test.ts
npm test -w web -- offline-progress.test.ts assistant-suggestions.test.ts
npm run test
npm run coverage
npm audit

docker build --no-cache -f api/Dockerfile -t action-plan-api:v8-qa .
docker build --no-cache -f web/Dockerfile -t action-plan-web:v8-qa .
```

A successful suite is only the beginning of the remaining AP2 acceptance work.
