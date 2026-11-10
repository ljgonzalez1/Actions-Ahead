# Action Plan v8

Action Plan organizes a plan as a dependency graph, a calendar and a board. It includes a Kanban, independent notes, read-only share links and Word instructions for an external assistant. The web client, API, gateway, PostgreSQL and S3-compatible store run as separate services. The v8 user interface supports Español, English, Português and further translated regional variants through the language picker.

## Start a fresh instance

Use a new directory and empty PostgreSQL and S3 storage. The default Compose project is `action-plan-v8`. `data` and `s3` are bind mounts. The database uses the `pgdata` volume.

1. Copy [example.env](example.env) to `.env`, then replace the marked example passwords and S3 keys. Set `ALLOWED_HOSTS` and, when publishing, `PUBLIC_URL`. Keep `.env` private; it is not committed.
2. Run the commands below.
3. Open `http://localhost:8080` for the local example. Sign in with the configured administrator account to create or approve the first user.
4. Sign in as a user and import [data/examples/complex-v8/tasks.yaml](data/examples/complex-v8/tasks.yaml) from Options to try the example.

```sh
cp example.env .env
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
- For a separate public API entry point, the gateway can route its API virtual host to the same API pool. Add that host to `ALLOWED_HOSTS`, authorize the intended origins and use HTTPS with bearer authentication for external clients. The supplied browser client uses same-origin API routes by default, or an independently configured HTTPS API origin through `API_PUBLIC_URL` at runtime.
- Configure your HTTPS reverse proxy using [gateway/reverse-proxy.example.conf](gateway/reverse-proxy.example.conf) as a starting point. Match body limits, use `TRUSTED_PROXIES` for proxies that actually connect to the gateway, and include the public host in `ALLOWED_HOSTS`.

### Production multi-host deployment

For true host-level redundancy, use the [Swarm multihost deployment and recovery guide](docs/SWARM_HA_DEPLOYMENT.md). It includes [swarm/stack.yml](swarm/stack.yml), a versioned-secret deployment script (`node swarm/deploy.mjs`), a separate TLS gateway on each edge host and the [Keepalived VIP templates](swarm/keepalived/keepalived.conf.example). **Multiple containers on one server are not host-level HA**: Swarm needs three independent healthy managers, at least two edge hosts, an independently redundant public entry, and external shared PostgreSQL and S3. The gateway runs behind a host-level VIP or redundant external load balancer, not on a single proxy. See the guide for migration ordering, maintenance, health checks, failover tests and rollback.

The [API client integration guide](docs/API_CLIENT_GUIDE.md) covers public API origins, browser cookies, bearer tokens, CORS, CSRF, retries and examples for external clients. The [timeout matrix](docs/V8_TIMEOUT_MATRIX.md) distinguishes client deadlines, proxy inactivity, S3 requests and Word generation. The new `npm run test:infra` runs deployment invariants and live HTTP server tests without third-party dependencies; `npm test` includes it, and both production Dockerfiles require it in their test stages.

### Optional PostgreSQL snapshot service

Add `backup` to `COMPOSE_PROFILES` and set `BACKUP_DB_PASSWORD` and `BACKUP_CONFIRM_TARGET` as described in [example.env](example.env). The worker dumps a consistent source snapshot and applies it in one transaction to the dedicated second PostgreSQL cluster. It checks the cluster IDs before restoring. The interval defaults to 300 seconds. Inspect `docker compose logs backup` for the result of each snapshot.

This profile implements periodic database snapshots, **not** commit-by-commit replication or automatic restoration to the primary. Backup alerts and administrator controls are not supplied by this profile. Test restoring a backup before relying on it. S3 object bytes are managed separately from PostgreSQL and need their own backup.

## API and configuration

The API uses a same-origin HttpOnly session cookie for browser requests. Native clients can obtain a limited access token from `POST /api/auth/token` and send it as `Authorization: Bearer …`. Use HTTPS and replace the sample account and host values with authorized settings.

```sh
curl -fsS https://plan.example.com/api/health
curl -fsS -H "Authorization: Bearer ${PLAN_TOKEN}" https://plan.example.com/api/plan
curl -fsS -H "Authorization: Bearer ${PLAN_TOKEN}" https://plan.example.com/api/ops/example-operation-id
```

Send edits with the plan revision `rev` and progress with the node record's `version`. Use a unique `X-Op-Id` for a write and keep it when retrying the same request. The API checks the route and body under that identifier. A `202` means the receipt is still pending. A `409` requires resolving a conflict or retrieving the original receipt. User writes are serialized in PostgreSQL.

[example.env](example.env) documents the example configuration values read by the v8 code and its deployment services. The default normal proxy idle timeout is 13 seconds. Minor and major acknowledgments are 2.6 and 39 seconds. The Word download has a 65-second generation deadline and a 98-second proxy idle allowance. Nginx permits 128 MiB in the request body with 768 connections per worker. Adjust both proxies if changing deployment limits.

Password reset is visible when explicitly enabled and an HTTPS `PUBLIC_URL` and mail transport are configured. Configure a verified sender, then use `docker compose exec api node server.mjs mail:check recipient@example.com` to verify delivery in your deployment.

## YAML and Word

Independent HTTP clients can use the [v8 API client guide](docs/API_CLIENT_GUIDE.md).

The schema is [data/schema/tasks.schema.json](data/schema/tasks.schema.json). New plans use `format: 8`. The plan UID and the UIDs of tabs, lines and steps identify those elements. Keep them when renaming or moving items. Keys and fixed values use English. Plan text can use any supported language.

Options has independent YAML download and upload actions. Files can be pasted or selected. The importer accepts `.yaml`, `.yml` and the equivalent names with a final `.txt`. Number parts as `plan.part1.yaml`, `plan.part2.yaml` and so on. The assistant target is 10,000 declarations per file. The importer allows 16,384 declarations per part and 64 MiB combined, and defaults to 1,048,576 expanded steps. A private download is one file even above the per-file admission limit. The small-to-medium format round trip and multipart import rules apply independently of that download policy.

A private export includes the notes, share history and the owned S3 reference catalog as a signed `private_backup` section. Restore it in the originating account and installation while the referenced files remain available. Existing share tombstones and newer notes take precedence. A missing share is restored as history. S3 bytes, credentials and session tokens stay outside the YAML.

Use the robot in the sidebar for a new plan or an edit. Each operation yields one DOCX. An edit includes the complete base YAML with its UIDs and omits private account metadata. The prompt treats the YAML base as data and scopes changes to Part C. It includes the active JSON Schema. Use `npm run docs` with the project dependencies installed to regenerate the built-in example Word documents.

## Offline

A successful load stores the last confirmed plan, progress and tab data in the browser for that account and profile. The service worker keeps application assets. Sign out to revoke the device's local authorization and clear saved copies. Attachment binaries are fetched through the authorized API.

Supported progress actions may be saved locally while offline. The reconnection check compares an authenticated server timestamp with the previous anchor and applies pending progress in order only when the plan and its head agree and the anchor is at most six hours old. A conflict or an older anchor leaves the queue available for copying or discarding. Connected operations can advance the plan head and cause review. Real-browser testing of offline recovery, reconnection and account changes is still required before production deployment.

## Development and verification

```sh
npm ci
npm run typecheck
npm test
npm run check:docs
npm test -w api -- test/shares.test.ts
npm run coverage
npm audit
npm run schema
```

The [API Dockerfile](api/Dockerfile) and [web Dockerfile](web/Dockerfile) have independent typecheck, test and build steps; their builds require the test-stage marker. The root `npm test` also runs the local documentation-link check. **This checkout does not ship a CI workflow that starts a disposable Compose stack**, and a successful image build does not demonstrate that the deployed stack is healthy. No separate verification report is included.

For a **manual** deployment smoke test, use the configuration in `.env`, then run:

```sh
docker compose config --quiet
docker compose build
docker compose up -d
docker compose ps
# If HOST_PORT=8080 and the stack is ready:
curl -fsS http://localhost:8080/api/health
```

Check service health and logs before accepting the deployment. Manual acceptance work still includes browser-based offline/reconnection and session scenarios, database migrations with existing data, backup restoration, S3 persistence, HTTPS/reverse-proxy behavior, and SMTP delivery where configured. These are **not** proven by the unit tests or image builds.

## v8 contract status

**Do not treat successful Vitest suites as acceptance of the complete v8 implementation.**
The current backup profile is periodic snapshots (not commit-ordered replication with five-second debounce), the provided Compose stack is single-host rather than a validated multi-host orchestrator with redundant ingress, and device-specific PWA behavior has not been proven on physical devices. The v8 decision, XOR, quantitative-goal, nested-subbox, SMTP-admin and avatar contracts are also incomplete. A four-finding P1 safety patch is included; it is not a substitute for these missing functions. See [the v8 gap assessment](docs/V8_GAP_ASSESSMENT.md) and [the requirement register](docs/V8_REQUIREMENTS.csv). These gaps block certification against the supplied 196-step specification.

The Dockerfile stages run TypeScript checking and unit/integration tests available in the workspaces before building the corresponding artifact. The build **does not** currently run full Playwright E2E, multi-host failover, performance, backup-recovery or physical-device suites.


### Assistant request drafts (build.2)

Requests prepared in the AI creation/update dialog are saved to PostgreSQL under the authenticated account. Update drafts are tied to the immutable current plan UID; creation drafts are separate. The browser also keeps an account-scoped draft in IndexedDB so that a connection loss or automatic session expiry does not discard typing. When another device changes the draft, the dialog offers the confirmed server copy or requires explicit confirmation to replace it. The sample text shown in an empty field is a placeholder and is **never** submitted to the assistant, saved as a draft, or inserted in a generated Word document.

The primary language selector offers Español, English, Português and Français; the other previously translated regional variants remain under *Other languages*. This is intentionally the more inclusive interpretation of conflicting v8 locale specifications.

The draft workflow has new unit/integration tests, but full multi-device/browser acceptance has not been performed for this source archive. See `docs/V8_GAP_ASSESSMENT.md` before treating this build as a release.
