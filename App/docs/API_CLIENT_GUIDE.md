# v8 API integration: web, Electron, native, Swift, Flutter and other clients

This guide describes the **implemented HTTP transport**. For a detailed endpoint inventory see `api/src/http/routes/` and the corresponding tests. It is not an OpenAPI contract and should not be interpreted as a guarantee of endpoints not listed here. The API can be served under the same HTTPS origin as the frontend or a separate HTTPS API origin via the redundant edge gateway. It does not need React, browser state or JavaScript from the frontend.

## Transport and authorization

* **Public frontend**: `PUBLIC_URL=https://plan.example.net`. **Optional API**: `API_PUBLIC_URL=https://api.example.net`; empty means the API is at `PUBLIC_URL`. `ALLOWED_HOSTS` contains all public FQDNs. The gateway routes `/api/*` to API instances, adds a secret internal header (never send that secret from external clients) and routes all other paths, including `/shr/{id}`, to the web frontend. Both entry points must offer valid public TLS certificates and failover.
* Browser login uses `POST /api/auth/login` with JSON credentials. A successful login returns an HttpOnly session cookie. Same-origin requests use `SameSite=Lax` or stricter; a separate cross-site frontend uses `SameSite=None; Secure` only when `CROSS_ORIGIN_COOKIES=true` and **exact HTTPS** `CORS_ORIGINS` is configured. Browser requests use `credentials: 'include'`. Any authenticated unsafe cookie request must originate from the API host or an authorized frontend HTTPS origin. Unauthenticated preflight `OPTIONS` is supported. CORS `*` by default **never** grants cross-origin cookie credentials (no `Access-Control-Allow-Credentials`). Do not assume CORS protects native clients: authorization and scope checks live on the server.
* Native clients can use `POST /api/auth/token` to obtain an access token and send `Authorization: Bearer <token>`; this avoids cross-origin cookies and CSRF. Store tokens in the OS's secure credential store, never in web localStorage or in logs. HTTPS and explicit authorization still apply. Token revocation/expiration follows account and session policy; refresh/re-authenticate as required by the returned HTTP status.
* The browser- or PWA-installation UUID is a separate context identity, **not** a substitute for session authorization. A UID for a plan element is a different identity. All mutations are validated for user role, plan, revision, permissions and operation ID on the server.
* Every modifying action with idempotency support includes `X-Op-Id`: a unique identifier scoped to the action and its exact route/body. Reuse the same ID and identical intention after a lost response; never reuse it for a different payload. If a response is 202, query `GET /api/ops/{opId}` and retry only according to the resulting receipt and the operation contract. A 409 means manual conflict resolution or reconciliation may be required. After an API failover, the same persisted receipt is available on another replica because it lives in PostgreSQL.

## Example requests (replace placeholders)

```sh
export PLAN_API='https://plan.example.net'
export PLAN_TOKEN='REPLACE_WITH_A_VALID_ACCESS_TOKEN'

# Readiness (204 on success). No session and no plan content.
curl -i "$PLAN_API/api/ready"

# Public API configuration and client timing/limits.
curl -fsS "$PLAN_API/api/config"

# User's current plan (authorization required).
curl -fsS -H "Authorization: Bearer $PLAN_TOKEN" "$PLAN_API/api/plan"

# Read an idempotent operation receipt after a lost response.
curl -i -H "Authorization: Bearer $PLAN_TOKEN" "$PLAN_API/api/ops/REPLACE_OP_ID"

# Public shared view opens on the *frontend* origin, not an API cookie endpoint.
curl -i https://plan.example.net/shr/REPLACE_SHARE_ID
```

The examples above only describe supported classes of requests; use the API route definitions for actual JSON request shapes and record fields. Do not send arbitrary write bodies without validating the current schema. The exact `format: 8` plan schema is in `data/schema/tasks.schema.json`. Uploads have their own content type, limits and preview/confirmation flow; exporting a single private YAML file is distinct from admitting an input file/part. Never expose private YAML or file tokens in public shared views.

## Errors, caching and retries

All private operations return JSON errors with a stable `error.code` and localized or diagnostic `message`, with optional structured details. Typical meanings: 401 unauthenticated or expired, 403 permission/origin violation, 409 revision or operation conflict, 413 body too large, 421 unapproved public Host, 429 rate limited, 502/503/504 upstream or readiness issues. A 202 denotes an in-progress idempotent operation rather than a failure. Use a bounded retry with jitter only for recoverable failures, not a blind second write. Retain the pending action and check its receipt when an ACK may have been lost. The server sends `Cache-Control: no-store` for account data; do not treat public ping success as successful authentication.

For split-origin browsers, `GET /runtime-config.js` is served **from the frontend**, injects the configured API public origin at runtime and is kept locally by the service worker for offline startup. The frontend CSP `connect-src` is restricted to `'self'` and that configured HTTPS API origin. Revalidate permissions and epoch at reconnection; the offline queue is not permission to write on an outdated revision. Test on both an HTTPS same-origin deployment and the actual separate HTTPS API origin.

## Operational checks and compatibility

Keep a single external API origin per installation and run separate signed clients only through gateway routes. Before releasing another platform, verify login, token persistence, revoked token, operations receipts, same-origin and split-origin requests, CORS preflight, authentication expiration, 409 recovery, 413 limits, and TLS certificate errors. `node swarm/deploy.mjs verify` checks Swarm task distribution and live public readiness but is **not** a substitute for these contract tests.
