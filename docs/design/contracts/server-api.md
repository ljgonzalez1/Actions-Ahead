# Contract · server API of wave 2

The server engineer implements these routes; the UI engineers (flows, views, editor, docx) call them.
Types live in `src/shared/core/src/api.ts` (sections «this version · server API contract of wave 2» and «this version ·
forced states and timer actions»); new error codes in `src/shared/core/src/platform.ts`
(`PLATFORM_ERROR_CODES`, sentences in `m.errors` of the five locales). Every change route keeps the previous version's
`X-Op-Id` semantics (`OP` config) and the error shape `{ error: { code, message, params?, issues? } }`.
The full reference of the API (every route, header and code) is `docs/api/README.md` + `src/backend/openapi/openapi.yaml`.

**this version rule for `X-Op-Id` (REQ_DB_WRITES):** a retry is the same request. The server stores a
fingerprint (route + body) with the id: the same id with another body → 409 `op-mismatch`. The answer of
`POST /api/plan/edit`, `/api/state/intent`, `/api/state/transition` and `/api/plan/upload/apply` is kept
in the same transaction as the change, so a retry after a lost response gets it (`X-Op-Replay: 1`) and
`GET /api/ops/:id` shows `status: applied` with its `result`.

## YAML of the plan (Options)

- `GET /api/plan/yaml` → **one complete file** of the whole plan (any admitted size, streamed),
  `Content-Disposition: attachment; filename="plan.YYYY-MM-DD_HH.MM.yaml"`, never parts. Name: `?stamp=YYYY-MM-DD_HH.MM`
  (the device's local time) or `?tz=<IANA zone>`; default the plan's zone, else UTC. Header `X-Plan-Rev`.
- `GET /api/plan/yaml?private=1` → the same plus the owner-only `private:` sections (share-link history,
  notes active and archived, authorised S3 references). Re-importing that file (upload, route modify)
  merges them: upsert by token / uid, never a duplicate, never a revoked or expired link active again,
  never an object repointed; links or notes of another account are refused (`private-duplicate`); the
  apply answers `private: PrivateMergeReport`.
- `POST /api/plan/upload/preview` → `multipart/form-data` (`file` parts, repeated, names normalised with
  `normalizeYamlFileName`; or a pasted `text` field, read as `tasks.yaml` — not both; `route` = `replace` |
  `modify` (`intent` accepted too); optional `source` = `upload` | `assistant`) or JSON `{ files | text,
  route | intent, source? }`. Answers `UploadPreviewResponse` with the the format of the app issues and, new:
  - `deletions: DeletionReport[]` — explicit `delete:` entries and elements a whole same-plan file leaves
    out, each with its consequences (empty for `replace`, covered by REPLACE_CONFIRMATIONS);
  - `manifest: { digest, total, items, source }` — the canonical diff by uid: `{ uid, kind, id, title, op:
    create|update|move|delete, fields }`, complete up to 20,000 items inline;
  - `private` (what a private file would merge, or null), `rev`, `expiresAt` (30 min), and the `token`
    of a staged proposal bound to account + plan + revision + bytes digest + manifest digest.
- `GET /api/plan/upload/changes?token=&offset=&limit=` (limit ≤ 5000) → `UploadChangesResponse { total,
  offset, items }`: every manifest item of a staged preview, paged («View all»).
- `POST /api/plan/upload/apply` → JSON `{ token, confirmations?, deletions?, approve? }` (no files: the
  server keeps the validated document with the uids it assigned; files sent again must be byte for byte
  the same, else 400 `upload-token`). Refused: another revision than the preview's (400 `upload-token`),
  a deletion whose uid is not in `deletions` (400 `delete-unconfirmed`, params `{ count, missing }`), a
  replacement without both confirmations (400 `replace-unconfirmed`), a proposal of `source: assistant`
  without `approve` = `manifest.digest` (409 `proposal-changed`, params `what`). A token is used once.
- Assistant proposals (`source: assistant`, REQ_DOCX_VALIDATE_CHANGES): a `private:` section → 422
  `proposal-scope` (field `private`); another plan with route modify → 422 `upload-intent` / `proposal-scope`.
- Limits: 67,108,864 bytes of YAML per delivery (`MAX_UPLOAD_BYTES`), counted as they arrive and before
  decoding (413 `upload-too-large`, params `{ max, file? }`); the request itself above `GATEWAY_BODY_MAX`
  (134,217,728) → 413 `request-too-large` (the API's copy; the gateway's own 413 uses the same code);
  16,384 nodes per file → 422 `plan-limit` `{ scope: 'file', max, count, file }`; 1,048,576 for the
  combined plan (`PLAN_STEPS_MAX`) → 422 `plan-limit` `{ scope: 'plan', max, count }`. Both carry `issues`.

## Shared links

- `GET /api/shares` → `SharesResponse`: every link of the account, newest first, active, expired and
  revoked (`status` always present), with `url` (null when `PUBLIC_APP_URL` is empty).
- `POST /api/shares` → create (as before; the limit counts active links only). `POST /api/shares/:id/revoke`
  → `{ share }` (revoked links stay in the history). the previous version's `DELETE /api/shares/:id` is retired (404).

## Notes

- `GET /api/notes` → active notes; `GET /api/notes?archived=1` → archived ones (`archivedAt` set).
- `POST /api/notes/:uid/archive` and `POST /api/notes/:uid/restore` (body `{}`, X-Op-Id) → `NoteResponse`
  (same uid, same text, same creation). Idempotent; restoring past the limit of active notes → 409 `note-limit`.

## Search (REQ_SEARCH_INDEX)

- `GET /api/search?q=…&line=<uid>&tab=<uid>&tag=…&cursor=…` → `SearchResponse` (accent- and
  case-insensitive; every word must match a field: title, line, tags, tab names, description, type, or
  the visible name of an attachment of the step; ranked by the field the first word matches; 50 per page,
  `next` is an opaque cursor; scoped to the account and resolved against the current plan). Empty query
  without filters, a malformed uid or a cursor of another query → 400 `invalid-body`.

## Drafts of the assistant document (REQ_DOC_DRAFTS)

- `GET /api/drafts/create`, `GET /api/drafts/update` (the update draft belongs to the current plan) →
  `DraftResponse` (`{ draft: null }` until saved).
- `PUT /api/drafts/:flow` (X-Op-Id) with `DraftSaveRequest` → `DraftResponse`; 409 `draft-conflict` with
  `params.revision` (and `updatedAt`) when the base revision is older (GET shows the stored version); the
  same text again with a stale base is accepted (a lost answer); at most 1,000,000 characters (413).
  `accountUid` (optional) names the account the draft was written for: when it is not the account of the
  session (another account signed in on the device meanwhile) → 409 `draft-account-changed`, nothing saved.
  The app sends it and keeps an unsent draft only for the account that wrote it.

## Forced states and timer actions (REQ_FORCE_STATE, REQ_TIMERS_FORCE)

- `POST /api/state/transition/preview` `{ nodeId, to | timer, at?, reason? }` → `TransitionPreviewResponse
  { preview, rev, version }` (effects by uid, digest of the core).
- `POST /api/state/transition` (X-Op-Id) `{ …, confirmed, digest, version? }` → `TransitionCommitResponse
  { seq, hash, records, preview, audit }`; re-validated in the write transaction: 409 `transition-reconfirm`
  (params `rules`, `digest`), 409 `transition-forbidden`, 422 `transition-not-allowed`, 409 `exclusive-occupied`.
- `GET /api/state/:uid/audit` → `{ entries }` (forced transitions, timer actions, automatic completions).

## Revisions (REQ_API_CONTRACT)

- `GET /api/plan` sends a strong `ETag: "<rev>-<hash>"`; `If-None-Match` → 304. `POST /api/plan/edit`
  accepts `If-Match` (another revision → 412 `precondition-failed`, params `{ rev, base }`); the body `rev`
  keeps its the previous version meaning (409 `plan-conflict` params `{ rev, base }` when another device touched the same
  elements; merged otherwise). `GET /api/sync` also answers `rev` (the content revision).

## Push subscriptions and reminders (REQ_PUSH_SUBSCRIPTION, REQ_RECURRENCE_NOTIFY, REQ_PUSH_SEND)

- `POST /api/push/subscribe` (basic body `{ endpoint, keys: { p256dh, auth } }`) now records the device of
  the request (`X-Device-Id`): one subscription per account + device; the same endpoint again is
  idempotent; a new endpoint of the same device replaces the old one. `POST /api/push/unsubscribe`
  `{ endpoint }` removes it; `DELETE /api/devices/:uuid` removes its subscriptions too.
- `GET /api/push/subscriptions` → `{ subscriptions: [{ device, createdAt, updatedAt }] }` (never the endpoints).
- The server sends one reminder per occurrence of a recurring step (at its effective start, in the
  series zone), with the app closed. Payload of the push message: `{ title, body, tag, url }` with
  `url = /?step=<uid>&occurrence=<occurrence key>` (the service worker's `notificationclick` opens
  `data.url`; the app should open that step and occurrence — integration point for the app).

## Contract differences against the version fixed before the work (for the UI engineers)

1. Apply takes `deletions` (the uid of every item of `preview.deletions`; there is no confirmation
   string) and `approve` (= `manifest.digest`, required for `source: assistant`); files are not resent.
2. The preview answers `deletions`, `manifest`, `private`, `rev`, `expiresAt` besides the previous fields.
3. Multipart: `route` or `intent`, optional `source`; `text` together with files is refused.
4. New routes: `GET /api/plan/upload/changes`, `/api/state/transition/preview`, `/api/state/transition`,
   `/api/state/:uid/audit`, `GET /api/push/subscriptions`.
5. `GET /api/plan/yaml` takes `stamp` / `tz`, answers `X-Plan-Rev`; shares' `url` may be null; the share
   limit counts active links; restoring a note past the active limit is `note-limit`; drafts are limited
   to 1,000,000 characters and accept a retry of the same text.
6. Revisions: `ETag`/`If-Match`/`If-None-Match`, `412 precondition-failed`, `params.base` in conflicts,
   `rev` in `GET /api/sync`, `409 op-mismatch` for a reused `X-Op-Id` with another body.

## Assistant document (docx engineer)

- `POST /api/docs/assistant` `{ mode: 'create' | 'update', request: string, locale?: LocaleCode }` →
  **one** `.docx` stream per operation, whatever the size of the plan; bounded by
  `DOCX_GENERATION_TIMEOUT_MS`.
