# v0.8.1 report · services (S3 catalog, avatars, mail panel, password recovery)

Branch `area/services` (it merged `main` once, to get the regional i18n test). Scope: storage (`backend/src/services/storage/**`,
`attachments/service.ts`), avatars, mail (`mailer.ts`, `accountMail.ts`, `services/mail/**`), the avatar, profile and recovery
parts of `accounts.ts`, `passwordRecovery.ts`, their routes, new tables, and on the app side the administration panels,
registration with avatar, password recovery, avatar in the profile and the attachment placeholders.

## Steps and request items

| ID | State | Notes |
| --- | --- | --- |
| AP2_S3_CONFIG | Done (not verified against real providers) | One adapter (`storage/s3.ts`): endpoint, region (`auto` for R2), bucket, credentials, TLS through an `https://` endpoint (extra CAs: `NODE_EXTRA_CA_CERTS`), path or virtual-host style, prefix. Startup self-check (in `migrate`, `serve` and `storage:check`) creates the bucket when missing, writes, reads and deletes a probe and detects conditional writes/deletes (`S3_CONDITIONAL_WRITES=auto`). Tested with a signed fake S3; versitygw, AWS S3, MinIO and R2 were **not** exercised. |
| AP2_S3_CLAVES_USUARIO | Done | Keys `users/{uid}/documents/{sha256}-{YYYYMMDDTHHmmssSSSZ}.zip`, `…/thumbnails/{sha256}-….webp`, `…/avatars/{sha256}-….webp`; the hash is of each object's own bytes; UTC timestamp with millisecond precision. Reserved first (unique `store, object_key` in `storage_objects`), written with `If-None-Match: *` where supported; a collision (DB or store) takes the next millisecond. Owner, kind, size, etag, state and original↔thumbnail (`original_id`) recorded; downloads check ownership through `storage_refs`. |
| AP2_S3_REFERENCIAS | Done | Catalog `storage_objects` (pending · available · review · deleting) + `storage_refs` (entity kind/uid/role). Uploads are confirmed only with their reference, in the entity's transaction. `reconcile()` (every instance, every 15 min, and a panel button) removes reservations whose object never arrived, marks unconfirmed uploads and unreferenced objects as purge candidates and repairs drift. Archived lines: see integration points. |
| AP2_S3_RECORTAR | Done | Admin purge: preview (review, stale pending, objects only in the store after a grace) saved as a run → confirmation with a signed token (once, expires in 15 min) → per candidate a transaction re-checks under the row lock (no references, not retained) → conditional delete on the etag where supported → per-object log (`storage_deletions`). A new reference to an object being deleted is refused (`storage-gone`). Failed deletions stay pending (backoff) and are retried safely; a crash after the store delete ends as `deleted`. Retention hook for the backup service (`registerRetentionProvider`). The DB trimming (`trim.ts`) now deletes objects only through the same path. |
| AP2_S3_RECUPERAR | Done | Store failures classified (missing, denied, precondition, timeout, unavailable, failed); only transient ones are retried (2 retries, full-jitter exponential backoff, cap 4 s); transfer timeouts grow with the size (slow-link budget). API: 404 `file-missing`/`avatar-missing`, 502 `storage-denied`, 503 `storage-timeout`/`storage-unavailable` + `Retry-After`; references are never dropped. App: thumbnails retry transient failures (and again on `online`), then show the kind icon; the viewer shows a reason-specific message with «Try again» (not for missing). |
| Section 1 · image rule | Done | the previous version rule kept (2048 × 2048 box without enlarging, WebP 95, refused rather than lowered); new tests for orientation (EXIF 6), transparency (alpha kept), 1 × 1 pictures and names. |
| AP2_AVATAR_SUBIR | Done | Content-sniffed format (jpeg, png, webp, gif, heif, avif, tiff; SVG and fakes refused), size ≤ 20 MiB, pixel limit 50 Mpx checked from the header before decoding, min side 64 px, EXIF orientation applied, crop from the preview (`resolveAvatarCrop`, shared by app and server), 512 × 512 WebP q82 without metadata. |
| AP2_AVATAR_ALTA | Done (app part not verified on a phone) | `POST /api/auth/register/avatar` → one-use token (hash stored, 2 h), the object stored under the uid the account will take; `register` claims it in its transaction; approval keeps it; rejection deletes it; unused tokens expire and maintenance removes their objects. Form keeps every field on errors. |
| AP2_AVATAR_AJUSTES | Done (UI not verified in a browser) | Profile dialog (users) and Profile panel (administrator): current avatar, replace/remove with preview, old one kept on failure, URL carries `?v=rev`. |
| AP2_AVATAR_REEMPLAZAR | Done | Publish + validate first, switch the reference in a transaction on `user_avatars` (single active avatar, `rev`, optional `?rev=` precondition → `avatar-conflict`), old object queued and deleted after commit (retried when the store fails). Two concurrent replacements tested. |
| AP2_CORREO_PANEL | Done (real SMTP2Go not verified) | Mail settings only in the panel (`mail_settings`, one row): enabled, host, port, none/starttls/tls (none only to localhost), user, password, no-reply sender and name; SMTP2Go defaults `mail.smtp2go.com:2525` STARTTLS. Password AES-256-GCM with `SECRETS_KEY` or a key file written once by `migrate`; masked in the panel and never in logs/errors; another key → status `locked`. Optimistic `version` against concurrent saves. |
| AP2_CORREO_VERIFICAR | Done | Separate Save and Test; Test sends a 6-digit code (hash only, 15 min, 5 tries, one use) to a typed address, bound to the saved `revision`; verification re-checks the revision under lock; any SMTP/sender change bumps the revision, voids codes and unverifies. User mails blocked unless enabled + verified + password readable; the test is allowed meanwhile. |
| AP2_CORREO_CUENTAS | Done | Durable outbox (`mail_outbox`): one row per logical e-mail with a unique key per transition (`request-received:<uid>`, `admin-request:<uid>`, `approved:<uid>`, `created:<uid>`), written in the transition's transaction; workers on every instance with `for update skip locked` + lease; transient → retry with backoff (3 tries), definitive → failed, ambiguous (connection lost after the server accepted DATA, or a lease that ran out) → never retried automatically, «Send again» in the panel. 5 e-mails per address per 24 h, counted in PostgreSQL under an advisory lock. Account state never depends on mail; no passwords in mails. |
| AP2_CORREO_MENSAJES | Done | Pick a user, preview (recipient resolved on the server, readiness, revision), send with an op id (double click/retry → one e-mail; same id with another message → 409); recipient or settings changed after preview → `mail-recipient-changed` / `mail-config-changed`; disabled/unverified blocked; provider error shown without credentials. |
| AP2_ADMIN_PERFIL | Done | `PUT /api/admin/profile` edits names, phone, e-mail of the session's admin (identity fields refused with `profile-identity`), same validation; avatar through the same flow. `sendAdminAlert(deps, key, {subject, text})` (wiring.ts) sends to the saved admin e-mail only when mail is ready, idempotent by key. |
| AP2_ADMIN_SIN_TUTORIAL | Done | Server never returns `prefs.setup` for the admin and `setLocale` never starts first steps for it; the app (`lib/firstSteps.ts`) skips the language dialog, sizes and tutorial for the admin on first access, reload and role change. |
| AP2_RECUPERAR_CONTRASENA | Done (real inbox not verified) | Button and endpoints only when mail is enabled + verified and `PUBLIC_URL` is set; link `{PUBLIC_URL}/#reset=<token>` (fragment: never in server logs or Referer); 32-byte token, hash stored, 60 min, previous links voided; uniform 202 for known/unknown/admin; limits per IP and per account (DB); consumed atomically with the password change; all sessions revoked (token version); disabling mail stops pending links. The token is held in memory only by the instance that sends it (never stored in the outbox). |
| `.env` cleanup | Done | Removed `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_PASSWORD_FILE`, `MAIL_FROM`, `MAIL_FROM_NAME`, `ADMIN_EMAIL`, `PASSWORD_RESET_ENABLED`. CLI `mail:check` replaced by `mail:status [--sign-in]`; new `storage:check`. |

## Tests added or adapted

Backend (PGlite + HTTP API, local SMTP sink, MemoryStore with conditional ops and fault injection): `mail.test.ts` 32
(rewritten for the panel), `storage.test.ts` 16, `avatars.test.ts` 12, `recovery.test.ts` 5, `adminProfile.test.ts` 5,
`imageRule.test.ts` 4, `s3.test.ts` 25 (was 8: fake extended with ETag/HEAD/conditions; retries, classification, backoff,
self-check), helper `smtpSink.ts`. App (Vitest, logic): `storageRecovery.test.ts` 25, `avatarCrop.test.ts` 14,
`firstSteps.test.ts` 6, `servicesForms.test.ts` 41. Totals on this branch: backend 238, app 164, core 166, i18n 86 — all
green; typecheck clean. Concurrency covered: two uploads with the same key, two avatar replacements, purge vs new reference,
two password confirmations, two message sends with one op id, two admins saving settings. Faults: S3 404/403/timeout/503,
failure between file and thumbnail, delete failures, crash after the store delete; SMTP 451/554/connection drop after DATA.

Existing tests adapted because v0.8.1 deliberately changed behaviour: `attachments.test.ts` (new key layout + catalog checks),
`admin.test.ts` (trimming removes S3 objects only through the catalog; store-only objects belong to the purge),
`config.test.ts` (S3 timeout 39 s, `conditional`; `passwordReset`/`mail` gone), `helpers.ts` (`SECRETS_KEY`, options for an
SMTP transport, a clock and a store).

## Configuration

- New env: `SECRETS_KEY` (≥ 32 chars, no spaces; empty → `SECRETS_KEY_FILE`), `SECRETS_KEY_FILE` (default
  `/run/plan-secrets/key`, written once by `migrate`, mode 600; must be a volume mounted only by migrate/API/backup),
  `S3_CONDITIONAL_WRITES` (`auto` default · `on` · `off`). Changed default: `S3_TIMEOUT_S` 30 → 39. `PUBLIC_URL` is now
  required for recovery links. Documentation of `template.env` is the infra engineer's.
- Tunables: `shared/config/src/services.ts` (`STORAGE_KEYS`, `STORAGE_RETRY`, `STORAGE_CATALOG`, `AVATAR`, `MAIL_SETTINGS`,
  `MAIL_OUTBOX`, `ADMIN_MESSAGE`, `PASSWORD_RECOVERY`, `SECRETS`). `MAIL.*` timeouts in `server.ts` untouched (timeouts area).
- Tables: `storage_objects`, `storage_refs`, `storage_deletions`, `storage_purge_runs`, `user_avatars`, `registration_avatars`,
  `mail_settings`, `mail_tests`, `mail_outbox` (`password_resets` reused).

## Endpoints

Public: `POST /api/auth/register/avatar`, `POST /api/auth/password-reset`, `…/check`, `…/confirm`; `register` accepts
`avatarToken`; `/api/config.passwordReset` is live. Any role: `GET|PUT|DELETE /api/me/avatar`. Admin: `PUT /api/admin/profile`,
`GET|PUT /api/admin/mail`, `POST /api/admin/mail/test`, `…/verify`, `GET /api/admin/mail/outbox`, `POST …/outbox/:id/retry`,
`POST /api/admin/mail/messages/preview`, `POST /api/admin/mail/messages`, `GET /api/admin/storage`, `POST …/storage/preview`,
`…/purge`, `…/reconcile`, `GET …/storage/deletions`, `POST …/deletions/retry`, `GET /api/admin/users/:id/avatar`.
`SessionUser.avatar` and `AdminUser.avatar` added (optional). Error codes: `SERVICES_ERROR_CODES` (core), localized in 5 locales.

## Integration points

- **Backup**: `deps.storage.registerRetentionProvider({ name, retainedKeys(store, keys) })` protects objects a restorable
  backup needs (a throwing provider protects everything); `sendAdminAlert(deps, 'backup-stuck:<since>:<window>', …)` for
  AP2_BACKUP_CORREO; the admin UI has a `PANELS` registry in `AdminApp.tsx` for a backup panel. Restores that re-reference
  objects must use `catalog.addRef` (refused while an object is being deleted).
- **Core / YAML (private YAML with S3 references, reimport)**: reference existing objects only through `catalog.idOfKey` +
  `catalog.addRef(trx, …)`; never write `storage_*` rows directly. **Archived lines**: `plans.cascade` deletes attachments of
  lines absent from the document, so an archive must keep the line in the document (its references then persist).
- **Infra**: mount the secrets-key volume (`/run/plan-secrets`) only in backend services; remove the old mail variables from
  compose/template; `NODE_EXTRA_CA_CERTS` for a private S3 CA; the bundled store is versitygw (conditional support detected).
- **Timeouts**: S3 default raised here; `MAIL.*` and client timeouts left to that area.
- Small edits outside the area: `http/app.ts` (avatar plugin), `http/context.ts`, `wiring.ts`, `services/trim.ts`,
  `db/schema.ts`, `shared/core/src/api.ts` (spread of error codes, avatar fields), five locale files (one spread line in
  `errors`), `app/src/app/setup.ts` / `session.ts`, `views/attachments/ThumbImg.tsx` / `Viewer.tsx`.

## Known limitations and not verified

- Not verified: a real SMTP2Go (or any external) delivery; versitygw, AWS S3, MinIO and R2 (only signed fakes and the
  MemoryStore); the UI in a browser, phones, screen readers, touch cropping and EXIF orientation on real cameras.
- PGlite runs one connection, so «concurrent» tests are interleavings, not true parallel transactions; row locks, `skip
  locked` and advisory locks are used as in PostgreSQL.
- A store without conditional writes cannot protect a foreign object that already sits at a freshly reserved key (the app's
  own writes stay unique through the DB reservations); conditional deletes depend on the provider (detected).
- A message with a secret (verification code, recovery link) is lost if its instance stops before sending (the person asks
  again) — by design, so the secret is never stored.
- Pre-existing files that were not Prettier-clean at the baseline (`schema.ts`, `env.ts`, `accounts.ts`, `trim.ts`,
  `attachments/service.ts`, some tests) were edited in place without reformatting them whole, to avoid churn and merge
  conflicts; new and fully rewritten files are formatted.
