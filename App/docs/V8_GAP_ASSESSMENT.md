# Action Plan v8 — source-based gap assessment

This report refers to the code in this archive and to the supplied `instrucciones(3).md` and `prompt(1).md`. `NOT_VERIFIED` in the linked requirement register is not equivalent to failure: it means no requirement-specific acceptance evidence was collected. This is a *partial source audit*, not a certification.

## Verified from source structure

- `shared/config/src/plan.ts`: `FORMAT_VERSION = 8`, `YAML_PARTS.declarationsPerFile = 16_384`, and default expanded node count `1_048_576`.
- `shared/config/src/server.ts`: YAML upload size is `64 * 1024 * 1024` bytes.
- `gateway/nginx.conf`: `worker_connections 768`. The reverse-proxy example allows 134217728 bytes. Effective runtime values still require verification.
- API/web Dockerfiles: tests are a dependency of production builds. This review adds per-image TypeScript checking before tests.
- `shared/config/src/locales.ts`: the runtime language registry and main selector now support exactly three languages (`es_CL`, `en_GB`, `pt_BR`), with fallback `en_GB`. Locale source files for earlier regions remain in the repository but are not referenced by the v8 runtime loader. Runtime verification is pending.
- `api/src/db/connection.ts` uses the PostgreSQL driver. The production Compose database is PostgreSQL. API tests use PGlite; this is not equivalent to integration tests on a real PostgreSQL server.
- `template.env` existed. The archive now additionally contains `example.env` and the README uses it for deployment examples.

## Input artifact compatibility

The attached `plan(1).yaml` declares `format: 5`, and the attached `assistant-create(2).docx` describes version 5 of the YAML contract. They are **historical examples**, not valid v8 acceptance fixtures. The controlling implementation specification explicitly requires `format: 8`. Do not attempt to import them unchanged into the v8 parser or silently rewrite the old examples as proof of support. Recreate representative scenarios under the v8 contract and test them separately.

## Confirmed compliance gaps / blockers

1. **AP2_BACKUP_SYNC, AP2_BACKUP_ALERTAS, AP2_BACKUP_RESTAURAR, AP2_BACKUP_TOGGLE, AP2_BACKUP_CORREO:** `backup/snapshot.sh` performs periodic full pg_dump + pg_restore snapshots every `BACKUP_INTERVAL_S` (300 seconds by default), not a commit-ordered change stream with 5-second inactivity debounce, durable commit checkpoint, administrative restore workflow or 6-hour stuck-backup notifications. Replacing this script with a timer of five seconds would *not* meet the guarantee and might damage the last good backup. Requires a separate, transactional replication design and integration tests.
2. **AP2_REPLICAS and AP2_ENTRADA_REDUNDANTE:** Compose deploys on one host. No complete multi-host Swarm/Kubernetes stack with demonstrated independent ingress/failover was found. Host-failure tolerance requires infrastructure outside this archive and a live test.
3. **AP2_TEST_E2E and AP2_TEST_CI:** Neither Dockerfile runs Playwright browser E2E, multi-host failover, storage integration on real PostgreSQL/S3, or the required scale suite. The existing fast suites are not a substitute. Typecheck is now a Docker build gate.
4. **AP2_IDIOMAS_TRES:** the source registry, loader and selector have been narrowed to three supported locales. User interface and translation regression tests on the complete dependency installation are still pending.
5. **AP2_PWA_ICONO_IPHONE, AP2_PWA_QA, AP2_PUSH_COMPROBAR:** physical-device installed-PWA icon adaptation, native installer and push delivery cannot be certified from source or Vitest alone.
6. **AP2_LIMITE_NODOS, AP2_LIMITE_YAML and AP2_LIMITE_NGINX:** constants appear aligned, but acceptance at exact 16,384/16,385, 1,048,576/1,048,577, 64 MiB/+1 B and 128 MiB/+1 B with effective proxy limits was not executed.
7. **AP2_ESCALA_QA:** no recorded controlled before/after measurements for 5,001+ visible nodes or one-million-node plan with peak memory/latency metrics.
8. **AP2_ITER_CREAR through AP2_FIN:** LXC creation, Cloudflare, production TLS, host failover and actual launch are intentionally future operational work. Nothing here certifies those steps.

## Testing and confidence

- `npm ci` was unavailable for a complete run in this environment: the earlier offline attempt lacked `yaml-2.9.1` in the npm cache, and the subsequent package installation timed out. No npm typecheck, Vitest, full Docker build, npm audit, real SMTP delivery or device testing was executed for this modified archive.
- Previous user-shared logs contain passing Vitest tests and an earlier typecheck failure; none of those logs verifies the modified source in this archive.
- `example.env` contains sample values only. Credentials must be replaced, protected (`chmod 600 .env`) and never committed. Never use `docker compose down -v` on real data.
- The requirement register starts at `NOT_VERIFIED` for every extracted AP2 requirement; do not mark them done without reproducible evidence of the exact behavior.

## Suggested acceptance order

1. Run `npm ci`, `npm run typecheck`, `npm test`, `npm run coverage`, `npm audit` and the per-image `docker build --no-cache` gates on a connected runner.
2. Implement commit-ordered replication, administrative recovery and failover on a disposable infrastructure testbed; write concurrency/fault-injection tests before relying on a secondary database.
3. Implement missing acceptance tests for importer limits, offline six-hour boundary and server-clock anchor, browser E2E and future calendar interactions.
4. Run the device matrix on real browsers/PWAs; archive logs, screenshots and versions.
5. Populate each AP2 row with evidence, including zero-status items. Do not approve production from unit tests alone.

## Changes made in this further source revision

- Three supported UI locales (es_CL, en_GB, pt_BR) are exposed as required by the later specification. The legacy regional messages remain as unreferenced source assets, not shipped by the lazy loader.
- The weekly calendar now offers selectable hourly slots, including right-click creation and keyboard-activatable time controls.
- `scripts/check-env-example.mjs` checks that the sample environment covers actual Compose and API variables; `npm run check:docs` runs it.
- The independent source-level API guide is in `docs/API_CLIENT_GUIDE.md`. These are implementation changes, not evidence of production acceptance.
