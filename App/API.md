# Action Plan v8 API

Use the public gateway over HTTPS. The frontend can share the gateway origin or use a separate same-site API origin configured through `PUBLIC_API_URL`. When separating origins, include both host names in `ALLOWED_HOSTS` and the exact frontend origin in `CORS_ORIGINS`. The gateway supplies its own authentication header to the internal API. See the [deployment guide](deploy/README.md).

## Authentication and permissions

The web client uses the HttpOnly session cookie from `POST /api/auth/login`. An external client can exchange credentials for a personal token at `POST /api/auth/token` after an administrator grants API access to the account. The token response contains the only copy of the secret and its `info.expiresAt` value. Use a finite lifetime. The token acts on behalf of its owner under that account’s role and API access setting. Revocation, a disabled account and password changes are checked in PostgreSQL. [Settings and sample environment](example.env)

```sh
BASE=https://plan.example.com
# Store the input on your own machine with mode 0600. Supply username, password, name and days.
curl -fsS "$BASE/api/auth/token" -H 'Content-Type: application/json' --data-binary @token-request.json
curl -fsS "$BASE/api/auth/me" -H "Authorization: Bearer $PLAN_TOKEN"
curl -fsS "$BASE/api/plan" -H "Authorization: Bearer $PLAN_TOKEN" > snapshot.json
```

The browser sends `X-Plan-Account` with the authenticated account UID on private requests. When that header is supplied, the API requires it to match the authenticated account. A public share uses its own read token at `/api/share/{token}` and opens at `/shr/{token}`. Public access reflects the link’s scope, expiry and revocation.

## Revisions and safe retries

| Endpoint | Preconditions and result |
| --- | --- |
| `GET /api/plan?device={uuid}` | Snapshot of the current plan, tabs and progress. Includes `rev`, `seq`, `seqHash` and a signed anchor when a device is supplied. |
| `GET /api/sync?seq={seq}&hash={hash}&device={uuid}` | Incremental changes from the confirmed head. Reload the snapshot when the base is no longer available. |
| `POST /api/plan/edit` | Send `rev` and an `ops` array. Edit operations target UIDs. The API validates the change against the current plan and reports `plan-conflict` on incompatible revisions. |
| `POST /api/state/intent` | Send `version` and `intent`. `intent.nodeId` is the target UID. A stale record returns `state-conflict`. |
| `POST /api/state/complete-selection` | Send `steps` with a `uid` and `version` for each step. The whole selection must remain valid as earlier steps complete. |
| `GET /api/state/{uid}/attempts` | Read the most recent 100 attempts of a step on the current plan. |
| `POST /api/state/correction/preview` | Send `uid`, `version` and `target` (`done` or `pending`). Returns diagnosis, effects and a token when the correction is eligible. |
| `POST /api/state/correction/apply` | Send the same correction fields, the token and the reason. The server evaluates the diagnosis again, then stores the approved correction and its audit entry in one transaction. |
| `GET /api/ops/{id}` | Recover the receipt for the authenticated account. A committed head, when supplied, identifies the commit whose response was lost. |
| `POST /api/ops/{id}/abandon` | Atomically retire a running request that has yet to commit, or retrieve evidence of a prior commit. |

For idempotent changes, send `X-Op-Id` with a unique ID for this account. Reuse the original URL, method, body and content type when retrying that operation. On `202`, poll its receipt. A committed receipt can outlast a lost response. When the receipt is `applied` and contains a committed head, refresh the confirmed state and compare the head. A timed-out request with an unknown outcome should be resolved through its receipt before sending new work. Receipts expire after one day. The web client checks a signed epoch and server time before replaying queued offline work.

```sh
curl -fsS "$BASE/api/state/intent" \
  -H "Authorization: Bearer $PLAN_TOKEN" -H "X-Op-Id: $OP_ID" \
  -H 'Content-Type: application/json' --data-binary @intent.json
curl -fsS "$BASE/api/ops/$OP_ID" -H "Authorization: Bearer $PLAN_TOKEN"
```

An example `intent.json` contains `{"version":0,"intent":{"type":"check","nodeId":"UID_FROM_SNAPSHOT"}}`. Replace the placeholder with the 64-character UID and use that record’s current version.

## Imports and downloads

`GET /api/plan/yaml` exports the active plan. To import, send JSON with `text`, `base64` or `files`. Use `base64` for exact source bytes and large transfers. Each entry in `files` includes its `name` and either `text` or `base64`. Use `intent: "replace"` for a new plan or an explicitly approved replacement, and `intent: "modify"` for an update. Call `POST /api/plan/upload/preview` first. Call `POST /api/plan/upload/details` with the token and page offset to read the exact before and after fields. Call `POST /api/plan/upload/apply` with the same files and intent, the preview token and the requested confirmations. The preview expires after 30 minutes. The server compares the byte digests, revision and head before applying. [YAML format, upload modes and part envelopes](data/README.md)

## Errors and availability

| HTTP | Client handling |
| --- | --- |
| 400 | Fix an invalid field, missing confirmation or expired preview. |
| 401 / 403 | Reauthenticate or check permissions. Keep unsent local commands private. |
| 409 | Read the error code and current revision. Reload before making a new edit or confirm the updated diagnosis. |
| 413 | Check the gateway body limit. The import validator reports YAML byte and node limits separately. |
| 422 | Read the validation issues, including file and source position when available. |
| 429 | Wait before retrying. Use the original operation ID if the retry is for a submitted write. |
| 503 | The service is starting, unavailable or in database maintenance. Follow `Retry-After` when supplied. |

API errors normally contain an `error` object with a machine-readable `code`, `message` and optional `params` or `issues`. The gateway can send an HTTP error without a JSON body. `/api/livez` checks the process and `/api/health` reports PostgreSQL readiness and S3 availability. Use the [environment and timeout table](README.md#api-and-configuration) when setting an outer proxy’s limits.
