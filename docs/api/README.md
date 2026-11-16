# Action Plan · connecting to the API

The one guide for any client of the API: other web frameworks, Electron and desktop packages (Linux,
Windows, macOS), Flutter, Swift, Objective-C, React Native, scripts. The web app is just one more
client: every rule (sessions, permissions, validation, revisions, idempotency, limits) lives in the
server. The machine-readable contract is [`openapi.yaml`](../../src/backend/openapi/openapi.yaml) (kept next to the code so the image's tests can read it) (OpenAPI 3.1; a test checks it
against the real API on every build). [`client.mjs`](../../src/backend/openapi/client.mjs) is a client with no
code of the app and no dependencies that runs the sequence of §9 (the build runs it too).

Every value below is **fictitious**: replace `https://plan.example.com`, `ana`, `Ejemplo-1234`, uids and
tokens with yours. Nothing here is a real credential, domain or address.

## 1. Base URL, version, TLS and origins

| Item | Value |
| --- | --- |
| Base | `https://plan.example.com` (site and API on one origin; the API lives under `/api/`), or an address of `PUBLIC_API_URL` (e.g. `https://api.example.com`) when the API has its own origin. An installation may list several addresses, tried in order by the app (REQ_API_CHAIN) |
| Path | `API_BASE_PATH` (only in `.env`): `/api/` by default, or a path below it such as `/api/beta/v1/`. Every route of this guide then lives below that path (`/api/beta/v1/plan`) and `/api/` alone answers 404. This guide writes the default `/api/` |
| Identity | `GET /api/instance` → `{ instance, version, path, addresses }`: the same `instance` on every address and replica of one installation, a different one anywhere else. With `?nonce=<16–64 of [A-Za-z0-9_-]>&user=<account id>` it adds `proof`, an HMAC only this installation can make for that account |
| Version | `GET /api/config` → `version` (the version of the app). Plan files start with `format:` and that same version, written as text; the commands of the offline queue are version 1 (`POST /api/sync/hello`) |
| TLS | Always HTTPS in production (terminated by the external proxy in front of the gateway). Plain HTTP only on a local network for development |
| Hosts | Only hosts of `ALLOWED_HOSTS` are answered (421 `host-not-allowed` otherwise) |
| CORS | `CORS_ORIGINS` (default `*`): any origin may call the API. Credentials (the session cookie) only from exact origins: the site's (`PUBLIC_APP_URL`) and those listed in `CORS_ORIGINS`. Exposed headers: `Content-Disposition, Retry-After, X-Op-Replay, ETag, X-Plan-Rev` |
| CSRF | A change (POST, PUT, PATCH, DELETE) signed in with the cookie must come from the API's own origin or a credentialed one (403 `origin-not-allowed`). Clients with `Authorization: Bearer` are not concerned |
| Gateway | Requests reach the API through the gateway (nginx), which adds an internal key; the API refuses requests without it (403 `gateway`). External clients never send that key |

Native apps (Flutter, Swift, Electron…) are not browsers: CORS does not apply to them; use a bearer
token (§2) and ignore cookies.

## 2. Sessions, renewal and permissions

- **Browsers:** `POST /api/auth/login` `{ username, password }` sets the HttpOnly cookie `ap_session`
  (`SameSite` from `SESSION_COOKIE_SAMESITE`, `Secure` over HTTPS) and answers `{ user }`. It lasts
  `SESSION_DAYS`; there is no silent renewal: a `401 unauthorized` means «sign in again» (keep what the
  person typed). `POST /api/auth/logout` clears it. `GET /api/auth/me` re-reads the account.
- **Native apps:** `POST /api/auth/token` `{ username, password, name, days? }` → `{ token, info }`
  (shown once; the administrator must have granted API access, else 403 `api-access`). Send
  `Authorization: Bearer <token>`. Renewal = ask for a new token before `info.expiresAt`; revoke old ones
  with `DELETE /api/me/tokens/:id`. A revoked or expired token → 401.
- **After a restore of a backup:** every session ends (a session belongs to the account's identity and to
  the generation of the data), so everyone signs in again: 401. API tokens are part of the data: the ones
  of the restored point keep working, later ones are gone.
- **Roles:** user routes refuse the administrator and the other way round (403 `forbidden`). Every user
  route acts only on the signed-in account (another account's uid is simply «not found»).
- **Rate limits:** 429 `rate-limited` with `Retry-After` (seconds) and `params.retryMs`.

## 3. Devices

Every installation (a browser profile, an installed PWA, a native app) has one random **device UUID v4
per account**, kept by the client and never derived from the session or the token:

```sh
curl -sS -b jar -c jar -H 'Content-Type: application/json' -X POST https://plan.example.com/api/devices \
  -d '{"uuid":"0f8fad5b-d9cb-469f-a165-70867728950e","label":"Escritorio"}'
```

Send `X-Device-Id: <uuid>` on every request after it (403 `device-forbidden` for another account's
UUID, 409 `device-unknown` when never registered). View preferences per device:
`GET|PUT /api/devices/:uuid/prefs/:planUid` (versioned; never broadcast as navigation). The
reconciliation of an offline queue (`POST /api/sync/hello`, six-hour rule) is described in
[`docs/design/contracts/offline.md`](../design/contracts/offline.md) §4–§6.

## 4. Formats

- JSON in and out (`Content-Type: application/json`, UTF-8). Instants are ISO 8601 in UTC
  (`2026-11-10T12:30:00.000Z`). Identifiers of the plan are uids of 64 `[A-Za-z0-9]`; readable keys
  (`id` in YAML) are only for references inside a file.
- Plan files are YAML with `format:` and the version of the app (manual: [`docs/format.md`](../format.md); schema: [`schema/tasks.schema.json`](../../schema/tasks.schema.json)).
- Uploads of YAML: `multipart/form-data` (recommended: the bytes travel as they are) or JSON (the YAML
  escaped inside: needs up to twice the room). Attachments: the raw body with `X-File-Name` (URI-encoded).
- Every error: `{ "error": { "code", "message", "params"?, "issues"?, "llm"? } }` — show the localized
  sentence of `code` (the app's `m.errors[code]` with `params`); `message` is English for logs.

## 5. Revisions, conflicts and retries

| Mechanism | How |
| --- | --- |
| Strong ETag | `GET /api/plan` answers `ETag: "<rev>-<hash>"`; `If-None-Match` with it → `304` |
| Precondition | `POST /api/plan/edit` with `If-Match: "<rev>-<hash>"` → applied only on that revision; else **412 `precondition-failed`** `{ rev, base }` |
| Revision field | The body `rev` of an edit: if another device changed the plan since, the edit is merged when it touches other elements (`merged: true`), else **409 `plan-conflict`** `{ rev, base }` (reload, show both, redo) |
| Progress | Each step's record has a `version`; an intent with another one → **409 `state-conflict`** `{ version, base }` |
| Operation id | `X-Op-Id: <8–64 [A-Za-z0-9-]>` on every change. The server stores id + **fingerprint** (route and body) + the answer **in the same transaction as the change**. The same id with the same body: never applied twice; the kept answer comes back with `X-Op-Replay: 1`. The same id with another body: **409 `op-mismatch`**. Kept 24 h |
| Slow change | Past `OPS_EARLY_REPLY_MS` (8 s) the answer is `202 { op: { status: 'running' } }`: poll `GET /api/ops/:id` (once a second) until `done`/`failed`, or give it up with `POST /api/ops/:id/abandon` (never applied after that unless it already was) |
| Lost answer | Ask `GET /api/ops/:id`: `applied`/`done` with `result` → it happened (use the result); `running` → wait; 404 `op-unknown` → it never arrived: send it again with the **same** id; `abandoned` → send it again with a **new** id |
| Deadline | `X-Ack-Timeout: <ms>`: the API never commits after it (504 `ack-timeout`: nothing applied) |
| Data generation | `X-Sync-Epoch` on queued changes: after a restore, an old epoch → 409 `epoch-mismatch` before anything runs |

Which operations accept a retry: every change route with `X-Op-Id` (edits, intents, transitions,
tabs, lines, uploads, notes, shares, drafts, attachments). Reads are always safe to repeat. Without
`X-Op-Id` a change is not idempotent: do not resend it blindly.

Distinguish the three kinds of failure: **conflict** (409/412: the data changed, reload and decide),
**transient** (network error, 5xx, 429, 503 `maintenance`, 504: try again later with the same op id),
**permission** (401: sign in; 403: not allowed, do not retry).

## 6. Maintenance

While an administrator restores the database from the backup, every write of every replica answers
**503 `maintenance`** with `Retry-After: 30` and `params.retryMs`; reads keep working. Keep the change
and send it again (same op id) after the wait. After a restore, queued offline changes get
`epoch-mismatch` and go to the person's review.

## 7. Limits

| Limit | Value | Error |
| --- | --- | --- |
| YAML bytes per delivery (sum of the parts, counted before decoding) | 67,108,864 (`MAX_UPLOAD_BYTES`) | 413 `upload-too-large` `{ max, file? }` |
| Request body (gateway, and the API's own copy) | 134,217,728 (`GATEWAY_BODY_MAX`) | 413 `request-too-large` |
| Nodes per file or part | 16,384 | 422 `plan-limit` `{ scope: 'file', max, count, file }` |
| Nodes of the combined plan | 1,048,576 (`PLAN_STEPS_MAX`) | 422 `plan-limit` `{ scope: 'plan', max, count }` |
| Files per delivery | 256 | 400 `upload-parts` |
| JSON body of other requests | 4 MiB (the document for assistants and the drafts: enough for their whole text) | 413 |
| Request for the document for assistants (`request` / `structure` of an edit) | 1,000,000 / 500,000 characters | 400 `invalid-body` `{ field, max }` |
| Draft text | 1,000,000 characters | 413 `invalid-body` |
| Search query | 200 characters, 8 words, 50 results a page | 400 `invalid-body` |

## 8. Routes (summary; every detail in `src/backend/openapi/openapi.yaml`)

Session: `/api/auth/login|logout|token|me`, `/api/config`, `/api/ping`, `/api/health`, `/api/instance`,
the account's own history `GET /api/me/activity`. Plan:
`GET /api/plan`, `POST /api/plan/edit`, `GET /api/sync`, tabs `/api/tabs…`, lines `/api/lines/:uid/…`.
Progress: `POST /api/state/intent`, forced states `POST /api/state/transition/preview` and
`POST /api/state/transition`, audit `GET /api/state/:uid/audit`. Operations: `/api/ops/:id`,
`/api/ops/:id/abandon`. YAML: `GET /api/plan/yaml` (`?private=1`, `?stamp=`, `?tz=`),
`POST /api/plan/upload/preview`, `GET /api/plan/upload/changes`, `POST /api/plan/upload/apply`.
Shares: `/api/shares`, `/api/shares/:id/revoke`, viewer `/api/share/:token`. Notes: `/api/notes`,
`/api/notes/:uid`, `/archive`, `/restore`. Search: `GET /api/search`. Drafts: `/api/drafts/:flow`. Files:
`POST /api/steps/:owner/attachments`, `POST /api/lines/:owner/attachments`, `GET|DELETE /api/attachments/:uid`.
Devices and offline: `/api/devices…`, `POST /api/sync/hello`. Assistant document: `POST /api/docs/assistant`.
Administration (role `admin`; the documented ones): the activity log `GET /api/admin/audit`, the network
lists `GET|PUT /api/admin/network`, the plan of any account `GET /api/admin/users/:id/plan/yaml`.

## 9. A session, step by step (curl)

`jar` is a cookie file; `$H` the device header. The same sequence runs in `src/backend/openapi/client.mjs` (the
build runs it against the API; the curl lines are its mirror and were not run as such).

```sh
B=https://plan.example.com
H='X-Device-Id: 0f8fad5b-d9cb-469f-a165-70867728950e'

# Sign in (a cookie) — or, in a native app: curl … /api/auth/token -d '{"username":"ana","password":"Ejemplo-1234","name":"Mi app","days":90}'
curl -sS -c jar -H 'Content-Type: application/json' -X POST $B/api/auth/login -d '{"username":"ana","password":"Ejemplo-1234"}'

# Register the device, read the plan with its ETag
curl -sS -b jar -H 'Content-Type: application/json' -X POST $B/api/devices -d '{"uuid":"0f8fad5b-d9cb-469f-a165-70867728950e","label":"CLI"}'
curl -sS -b jar -H "$H" -D headers.txt $B/api/plan -o plan.json        # ETag: "12-3f9c…"

# A guarded edit with an operation id (send the same command again after a timeout: replayed, never twice)
curl -sS -b jar -H "$H" -H 'Content-Type: application/json' -H 'X-Op-Id: cli-0001-edit' -H 'If-Match: "12-3f9c…"' \
  -X POST $B/api/plan/edit -d '{"rev":12,"ops":[{"op":"step.update","uid":"<step uid>","set":{"title":"Comprar pintura"}}]}'
#   200 { seq, hash, rev: 13, uidMap, issues, merged }   ·   412 precondition-failed   ·   409 plan-conflict { rev, base }

# What happened to a change whose answer was lost
curl -sS -b jar $B/api/ops/cli-0001-edit                                 # { op: { status: "applied" | "done", result } }

# Progress, and a forced state (preview → commit with the confirmed exceptions)
curl -sS -b jar -H "$H" -H 'Content-Type: application/json' -H 'X-Op-Id: cli-0002-check' -X POST $B/api/state/intent \
  -d '{"intent":{"type":"check","nodeId":"<step uid>"},"version":0}'
curl -sS -b jar -H 'Content-Type: application/json' -X POST $B/api/state/transition/preview -d '{"nodeId":"<step uid>","to":"done"}'
curl -sS -b jar -H 'Content-Type: application/json' -H 'X-Op-Id: cli-0003-force' -X POST $B/api/state/transition \
  -d '{"nodeId":"<step uid>","to":"done","confirmed":["deadline"],"digest":"<preview.digest>","reason":"Pagado por ventanilla"}'

# Changes made elsewhere since the head you know (reset: true → read /api/plan again)
curl -sS -b jar "$B/api/sync?seq=41&hash=<seqHash>"

# Search, the YAML (one file), a private export
curl -sS -b jar "$B/api/search?q=pintura"
curl -sS -b jar -OJ "$B/api/plan/yaml?stamp=2026-11-10_09.30"            # plan.2026-11-10_09.30.yaml
curl -sS -b jar -OJ "$B/api/plan/yaml?private=1"

# Upload a YAML (multipart): preview, then apply with the confirmations it asks for
curl -sS -b jar -H 'X-Op-Id: cli-0004-preview' -F route=modify -F 'file=@cambios.yaml' $B/api/plan/upload/preview
curl -sS -b jar -H 'Content-Type: application/json' -H 'X-Op-Id: cli-0005-apply' -X POST $B/api/plan/upload/apply \
  -d '{"token":"<preview.token>","deletions":["<uid of every preview.deletions>"]}'

# A file of a step
curl -sS -b jar -H 'X-Op-Id: cli-0006-file' -H 'Content-Type: application/pdf' -H "X-File-Name: $(printf 'Boleta%%20luz.pdf')" \
  --data-binary @boleta.pdf $B/api/steps/<step uid>/attachments

# Errors look like this
curl -sS -b jar $B/api/state/nope/audit                                  # 400 {"error":{"code":"invalid-body","message":"Invalid request (uid)","params":{"field":"uid"}}}
```

## 10. Uploads of YAML and assistant proposals

1. **Preview** (`POST /api/plan/upload/preview`): one file, several parts (`plan.part1.yaml`…, any
   order, names normalised: `x.yaml.txt` → `x.yaml`), or a pasted `text`. `route`: `replace` (a whole
   new plan) or `modify`. Nothing is written; the answer has the issues (file, line, column), a summary,
   the canonical **manifest** of every change by uid (`GET /api/plan/upload/changes` pages it), the
   **deletions** with their consequences, and a **token** valid 30 minutes and bound to the account, the
   plan, the revision and the bytes.
2. **Apply** (`POST /api/plan/upload/apply`): the token and the explicit confirmations — both
   `REPLACE_CONFIRMATIONS` to replace a plan with content; the uid of **every** deletion in `deletions`
   (an element absent from a file is never deleted without it). One transaction; a changed revision →
   400 `upload-token` (preview again).
3. An assistant's YAML is a **proposal**: preview it with `source: assistant`; apply it with `approve:
   <manifest.digest>` (what the person saw). It may not carry `private:` records nor target another plan.

## 11. Cuts and retries, in short

- Offline or a timeout: keep the change with its op id; on reconnection ask `GET /api/ops/:id` first.
- 5xx/503/429: back off (1 s, 2 s, 4 s… up to a minute, with jitter), same op id.
- 409/412: never retry blindly — reload (`GET /api/plan` or `GET /api/sync`), show both versions, redo.
- 401: sign in again, then resume. 403: stop.
