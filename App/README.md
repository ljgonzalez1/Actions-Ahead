# Action Plan v8

Action Plan organizes a plan as a dependency graph, a calendar and a board. It includes a Kanban, independent notes, read-only share links and Word instructions for an external assistant. The web client, API, gateway, PostgreSQL and S3-compatible store run as separate services.

## Start a fresh instance

Use a new directory and dedicated empty PostgreSQL and S3 storage. The default Compose project is `action-plan-v8`. `data` and `s3` are bind mounts. The database uses the `pgdata` volume.

1. Review [example.env](example.env) and set the values in `.env`. Replace the marked example passwords and S3 keys. Set `ALLOWED_HOSTS` and, when publishing, `PUBLIC_URL`.
2. Run the commands below.
3. Open `http://localhost:8080` for the local example. Sign in with the configured administrator account to create or approve the first user.
4. Sign in as a user, choose the whole plan or a tab, and import [the v8 sample](data/examples/complex-v8/tasks.yaml) from Options.

```sh
chmod 600 .env
docker compose config --quiet
docker compose build
docker compose up -d
docker compose ps
```

Use `docker compose down` to stop the stack. Preserve its volumes. Never run `docker compose down -v` on an instance with data.

### Services and network settings

- `gateway` publishes `HOST_PORT`. It routes `/api/` to the API and other app paths to the web service. The built-in web server serves `/shr/{id}` as an application route on reload.
- `migrate` initializes PostgreSQL, the account and signing configuration and the object store before the API starts. It is a one-shot service.
- `api` and `web` scale independently through `API_REPLICAS` and `WEB_REPLICAS`. API processes share PostgreSQL, the gateway key and S3. The supplied Compose configuration runs on one Docker host.
- `db` and `s3` are enabled by the default Compose profiles. For external services, remove the matching profile and configure the endpoint and credentials in `.env`. PostgreSQL supports TLS verification, a mounted CA file and managed RDS roots. S3 supports path-style or virtual-host-style requests.
- For a separate API origin, set `PUBLIC_API_URL` on web replicas, include both hosts in `ALLOWED_HOSTS` and authorize the frontend in `CORS_ORIGINS`. Use HTTPS and a same-site API origin for browser cookies. External clients can use a bearer token over HTTPS.
- The [reverse-proxy example](gateway/reverse-proxy.example.conf) defines the outer limits. Set `TRUSTED_PROXIES` to the private addresses of proxies that connect to the gateway. See the [multi-host deployment guide](deploy/README.md) for replica placement, TLS, health checks and the redundant edge.

### Optional PostgreSQL backup

Add `backup,backup-postgres` to `COMPOSE_PROFILES` for the local second cluster or only `backup` for an external destination. Set `BACKUP_DB_PASSWORD` and the explicit `BACKUP_CONFIRM_TARGET`. The worker seeds a consistent copy, applies committed transactions in order and advances the destination checkpoint in the same transaction. A new commit restarts the inactivity interval, five seconds by default.

Administration shows progress, failures and controls to stop and reclone the copy. The worker can alert the administrator every six hours during a blockage when verified SMTP is enabled. The [restore procedure](deploy/README.md#supervised-database-restore) validates an isolated candidate, checks S3 references, records a return point and changes the synchronization epoch before resuming traffic.

## API and configuration

The browser uses an HttpOnly session cookie. An external client can obtain a scoped access token from `POST /api/auth/token` when the administrator enables API access for its account. Send it as `Authorization: Bearer …` over HTTPS. Use the returned expiry and rotate or revoke tokens from account settings.

```sh
curl -fsS https://plan.example.com/api/health
curl -fsS -H "Authorization: Bearer ${PLAN_TOKEN}" https://plan.example.com/api/plan
curl -fsS -H "Authorization: Bearer ${PLAN_TOKEN}" "https://plan.example.com/api/ops/${OP_ID}"
```

Send edits with the plan revision `rev` and progress with the node record's `version`. Use a unique `X-Op-Id` for a write and keep it when retrying the same request. The API checks the route and body under that identifier. A `202` means the receipt is still pending. A `409` requires resolving a conflict or retrieving the original receipt. User writes are serialized in PostgreSQL. The browser sends the expected account UID in `X-Plan-Account` to protect requests during account switches. See the [API contract](API.md) for requests, retries and maintenance.

[example.env](example.env) and [template.env](template.env) document settings and defaults. Compose interpolates environment and `.env` values when rendering its service model. Dockerfile build arguments control the pinned images and build ID. API configuration comes from the process environment and the deployment's mounted secrets. Verify the effective settings privately with `docker compose config`.

| Operation or layer | Default |
| --- | --- |
| Nginx upstream connect | 6.5 seconds |
| Nginx ordinary upstream read or send idle interval | 13 seconds |
| Nginx Word, plan transfer, registration, avatar and SMTP-test upstream idle interval | 98 seconds |
| Nginx request body idle interval | 39 seconds |
| Browser ordinary request headers and cold session probe | 26 and 5.2 seconds |
| Browser long request headers and Word generation | 65 seconds |
| API minor and major acknowledgement | 2.6 and 39 seconds |
| S3 individual request | 39 seconds |
| Fastify request intake | 390 seconds |
| Nginx upload body and connections per worker | 128 MiB and 768 |

Apply the transfer allowance on the outer proxy too. The acknowledgement clock for a file starts after sending the body. Application failures can still return while the proxy's idle allowance remains open.


Set `SMTP_SETTINGS_KEY` to 64 random hexadecimal characters or mount the key with `SMTP_SETTINGS_KEY_FILE` on the API replicas and backup worker. Keep that key with the recovery materials. In Administration → Email, save the SMTP settings and authorized sender, send a test to a mailbox you control, and enter the six-digit code from the message within 15 minutes. Account notices and messages can send after verification and while email is enabled. Changing the transport, credentials, or sender requires a new test. The administrative alert address comes from the administrator’s saved profile. Password reset also requires HTTPS in `PUBLIC_URL` and `PASSWORD_RESET_ENABLED=true`. Run `docker compose exec api node server.mjs mail:check` to inspect the configured gate.

## YAML and Word

The [v8 schema](data/schema/tasks.schema.json) and [YAML guide](data/README.md) describe plan files. New plans use `format: 8`. The plan UID and the UIDs of tabs, lines and steps identify those elements. Keep them when renaming or moving items. Keys and fixed values use English. Plan text can use any supported language.

Options has independent YAML download and upload actions. Files can be pasted or selected. The importer accepts `.yaml`, `.yml` and the equivalent names with a final `.txt`. Number parts as `plan.part1.yaml`, `plan.part2.yaml` and so on. Each part carries a matching header and footer with its delivery and plan identity. Preview pages show the exact revision and payload that will be applied. Confirm an explicit line removal in the preview. The assistant target is 10,000 declarations per file. The importer allows 16,384 declarations per part and 64 MiB combined, and defaults to 1,048,576 expanded steps. A private download is one file even above the per-file admission limit. The small-to-medium format round trip and multipart import rules apply independently of that download policy.

Every numbered part starts with `format: 8` followed by a `part` mapping and ends with an identical `end_part` mapping. The mapping contains `format`, `plan_uid`, `delivery`, `base`, `index`, `total` and `declarations`. Use one fresh 16–64 character ASCII identifier for `delivery` and the same plan UID and base in every part. Count the entries in `lines[].steps` in that part, including group containers and members as separate declarations. Match the filenames and supply all parts. The matching mappings and declared count identify incomplete or mixed deliveries. The server verifies references after joining the complete parts.

`mode: lines` preserves omitted lines and steps. Specify `remove_lines` by UID or key for a whole-line removal and confirm that operation in the preview. The preview displays all before and after fields on request. It approves only the staged candidate, the original byte digests and the current plan revision and sync generation. To page through it from a client, send `POST /api/plan/upload/details` with the preview `token` and `offset: 0`, then use the returned `next` offset. The preview expires after 30 minutes.

A private export includes the notes, share history and the owned S3 reference catalog as a signed `private_backup` section. Restore it in the originating account and installation while the referenced files remain available. Existing share tombstones and newer notes take precedence. A missing share is restored as history. S3 bytes, credentials and session tokens stay outside the YAML.

Use the robot in the sidebar for a new plan or an edit. Each operation yields one DOCX. An edit includes the complete base YAML with its UIDs and omits private account metadata. The prompt treats the YAML base as data and scopes changes to Part C. It includes the active JSON Schema. Use `npm run docs` with the project dependencies installed to regenerate the built-in example Word documents. [Create example](data/docs/assistant-create-es-CL.docx) · [Edit example](data/docs/assistant-update-es-CL.docx)

Assistant drafts are stored by account and flow. Edit drafts also belong to their plan UID. A pending draft uses the original authenticated anchor and revision for automatic sync. If that anchor is stale, the plan changed, or a different draft has been saved, review the draft before sending it. Session expiry keeps pending drafts private until the same account signs in again.

## Offline

A successful load stores the last confirmed plan, progress and view in IndexedDB. The service worker caches the matching interface, including lazy screens and languages. A cold opening can show a previously authorized snapshot while the session probe runs. Automatic session expiry removes the readable snapshot and preserves sealed pending changes for the same account. Explicit sign-out also clears its queued work. Private attachments are fetched through the authorized API.

Supported progress and structural edits write to a local FIFO before projecting their result. The API checks the account, device, plan, epoch, revision, head and an authenticated server-time anchor. Automatic replay uses the same operation ID and runs within six hours inclusive. When it verifies a conflicting head, the API can rebase independent display fields. A committed receipt with a lost answer is recovered from the recorded head and a fresh snapshot. For incompatible operations, the review shows the original, local and current values. You can open the node, copy pending data and discard one entry at a time.

Installation and push support depend on the browser and operating system. See the [installation and device acceptance guide](web/PWA.md).

## Development and verification

```sh
npm ci
npm run check:docs
npm run typecheck
npm test
npm test -w api -- test/shares.test.ts
npm run coverage
npm audit
npm run schema
```

The install policy leaves esbuild's postinstall disabled. The lockfile supplies the native optional package for supported platforms. Keep optional dependencies enabled.

The API and web Dockerfiles gate production builds on typechecking, workspace tests and the expanded suite with disposable services. The web build uses the demo screenshots produced by the test browser. The [QA guide](qa/README.md) documents build targets, browser profiles, coverage, smoke checks and the deliberate failure test. The [CI workflow](.github/workflows/v8.yml) runs those checks against the candidate. See the [verification record](V8_VERIFICATION.md) and [requirement matrix](V8_ACCEPTANCE.md) for results and open acceptance cases.
