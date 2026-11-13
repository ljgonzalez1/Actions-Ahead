# Action Plan v8 — independent HTTP client guide

This guide describes the HTTP routes exposed by the source in this revision. It is suitable for
browser clients, Electron, native applications, and Flutter/Swift/React Native clients; no React
internals are needed. The request examples below are templates, not evidence of a live run.

## Base URL and transport

Configure the public API URL (`https://<your-api-host>` or the site's origin) and send requests to
`/api/...`. Use TLS on public networks. The browser gateway injects its internal `X-Gateway-Key`:
**external clients must never receive, store or send that secret**. Directly exposing the internal
API, without the gateway's authentication layer, is unsupported by this deployment configuration.

`ALLOWED_HOSTS` must accept the public hostname. When browser clients run on another origin,
configure `CORS_ORIGINS` and the gateway's TLS/cookie policy consistently. CORS does not affect
non-browser HTTP clients. For browsers the session is an `HttpOnly; SameSite=Lax` cookie and
cross-site authentication depends on the browser's cookie policy; CORS alone does not make a
cross-site session work. With the default `CORS_ORIGINS=*`, the server responds with the literal
`Access-Control-Allow-Origin: *` **without** `Access-Control-Allow-Credentials`: this permits
public, non-credentialed cross-origin reads, not cross-origin cookie sessions. Configure an
explicit list of trusted origins when scripts legitimately need credentials. Cookie-authenticated
write requests carrying an `Origin` header from an untrusted origin are rejected even when
CORS is set to `*`; this is a separate CSRF guard. Native integrations should prefer a scoped
personal access token. Set `PUBLIC_URL` to the actual external browser URL (including `https://`
when TLS terminates at a reverse proxy). The API uses that explicitly configured origin for
cookie CSRF validation if the proxy reports its internal HTTP scheme; unrelated origins remain
blocked. Keep the TLS gateway and proxy `Host`/scheme settings correct wherever possible. In particular, the documented `http://localhost:8080` browser deployment requires forwarding **`Host: localhost:8080`**, not `localhost` (without a port): The Nginx `gateway/default.conf.template` uses a `$http_host → $forward_host` mapping to retain the original Host authority, including its explicit port, with `$host` as a fallback when Host is absent. The previous `$is_request_port`/`$request_port` expression was invalid Nginx syntax and has been removed. `qa:docker` exercises a real gateway on port 8080 with authenticated writes and rejects a mismatched `Origin`. If an additional external reverse proxy runs on a nondefault public port, ensure its configuration also preserves that public authority or explicitly configure `PUBLIC_URL` including the port.

## Authentication

From a browser session (cookie jar shown for CLI reproducibility):

```sh
BASE='https://your-site.example'
curl --fail-with-body -sS -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"username":"EXAMPLE_USER","password":"REPLACE_WITH_PASSWORD"}' \
  "$BASE/api/auth/login"
curl --fail-with-body -sS -b cookies.txt "$BASE/api/auth/me"
```

`POST /api/auth/login` sets the session cookie and returns a JSON `user` object. `GET
/api/auth/me` returns the authenticated session user's data. `POST /api/auth/logout` clears
that cookie (204). Do not reuse an old cookie after logout, password rotation or account freeze.

A native client can request an access token through `POST /api/auth/token`, with JSON
`{"username":"...","password":"...","name":"My device"}`. The response carries the
created token; protect it as a secret and send `Authorization: Bearer <token>` on subsequent
calls. The administrator can disable API access for a user. Tokens can be listed/revoked at
`/api/me/tokens`. Do not use the browser-only cookie in a public device integration.

## Read, revisions, synchronization and changes

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/ping` | Public liveness signal; does not authenticate a session |
| GET | `/api/config` | Public, non-secret client configuration |
| GET | `/api/plan?device=<device-id>` | Private plan snapshot, revisions, nodes, tabs and storage metadata |
| GET | `/api/plan/yaml` | Private complete YAML export (`format: 8`) |
| GET | `/api/sync?seq=<number>&hash=<hash>&device=<device-id>` | Changes since a known head and an offline anchor |
| POST | `/api/plan/edit` | Revision-based edit request (`rev`, `ops`) |
| POST | `/api/state/intent` | One transition (`intent`, `version`) |
| POST | `/api/state/complete-selection` | Atomic selection of eligible steps |
| GET | `/api/ops/:id` | Read stored operation receipt |
| POST | `/api/ops/:id/abandon` | Stop an uncommitted operation or recover its committed state |
| POST | `/api/plan/upload/preview` | Validate files and preview a proposed YAML change |
| POST | `/api/plan/upload/apply` | Apply a confirmed preview (revalidated on the server) |
| POST | `/api/docs/assistant` | Generate one DOCX for creation or modification |
| GET | `/api/notes` | Notes of the authenticated account |
| POST | `/api/notes` | Create a note independently of the plan |
| GET | `/api/shares` | Owner's share history |
| POST | `/api/shares` | Create an authorized read-only share |
| POST | `/api/shares/:id/revoke` | Permanently revoke a share |
| GET | `/api/share/:token` | Public, limited read-only snapshot of a shared plan |
| GET | `/api/share/:token/head` | Public shared-plan revision/status |

Actual request and response types are in `shared/core/src/api.ts`; supported edit operations are
in `shared/core/src/edit/ops.ts`. A plan snapshot includes `rev` and the synchronization head
`seq`, `seqHash`. A new edit must use the revision it was based on, never overwrite the plan just
because a network retry or a second device has a newer revision.

An example of a read-only request, using a saved cookie:

```sh
curl --fail-with-body -sS -b cookies.txt "$BASE/api/plan"
```

## Safe retries and the receipt protocol

For a route marked as an operation, send a fresh stable `X-Op-Id` for each distinct intention.
Keep the **same** ID and body for retries of that intention. Different bodies with an existing
ID are rejected. Do not generate a new ID just because a response was lost.

An edit request has the shape `{"rev":<current-revision>,"ops":[...]}`. Construct the
individual `ops` from the documented operation types rather than inventing field names.
When the server cannot answer promptly, it can return `202` and an object with an `op` field.
Poll `GET /api/ops/:id`. Receipts may be `running`, `applied`, `done`, `failed` or
`abandoned`. `applied` means the commit is confirmed even if its final response is missing:
refresh the authoritative plan before advancing dependent local operations. Abandoning can
only roll back work that has not committed. Consult receipts after a timeout and do not
blindly repeat a mutation under a new operation ID.

The offline queue has an additional compatibility and elapsed-time policy: **automatic replay
requires an authenticated server anchor no older than six hours, matching account/plan/device,
format and epoch, plus current server-side authorization and revision checks**. An expired or
incompatible pending command is retained for human review, not silently applied or discarded.
The browser's `navigator.onLine` and `/api/ping` are not authentication or replay permission.

## YAML imports and share links

Plan files must declare `format: 8`; new UIDs have 64 ASCII alphanumeric characters. The
combined YAML byte limit is 67,108,864 bytes; declarations per file are limited to 16,384 and
the complete expanded plan to 1,048,576 nodes. The gateway allows a larger request body
(134,217,728 bytes), which is not a higher limit for actual YAML data. File names can end in
`.yaml`, `.yml` or `.yaml.txt` (the trailing `.txt` is normalized).

To import, first call `/api/plan/upload/preview` with the files and intention. Render the
returned diff and errors to the user; apply only the exact approved proposal and confirmations.
The API rechecks changes, revisions and authorization when applying. See the current import
schema at `data/schema/tasks.schema.json` and the file-reading implementation at
`api/src/http/input.ts`.

Share links use `https://<site-host>/shr/{token}`. The share token is a capability, not a user
session. Never include private plan cookies or offline caches in a public viewer. A revoked or
expired link is denied immediately, including on direct refresh.

## Error handling

The API uses structured errors with a stable `error.code` and optional `error.params`,
`error.detail`, and validation `error.issues`. Handle HTTP `400` (invalid request), `401`
(authentication), `403` (permission), `409` (conflict), `410` (gone share or operation), `413`
(upload limit), `429` (rate limit), `500` (server failure) and `503` (temporary unavailability).
Do not interpret an unauthenticated health response as authorization to write. User-visible
error text should be localized by the client, not generated from unsanitized server detail.

## What remains to verify externally

This document describes the source routes. It does not certify cross-origin cookie behavior,
real TLS deployment, failover, two-host synchronization, S3 availability or end-to-end contract
execution. Test every example against a disposable v8 deployment and record actual HTTP
responses before relying on the guide for a third-party production client.
