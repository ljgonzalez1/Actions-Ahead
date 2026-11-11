# Action Plan v0.8.0-alpha.8 — build.10: scoped implementation and acceptance evidence

> **Do not interpret source code, simulated counters, or passing unit tests as certification of a real 1,048,576-node deployment.** This archive deliberately does not claim production readiness. All acceptance results that require a real browser, server, two physical hosts, S3 or external SMTP are pending unless explicitly marked as run.

## How to read the scope

- **Implemented in build.10**: focused corrections to import limits, offline replay exclusion, Kanban local view memory, gateway host-port forwarding and automated build gates, with regression tests.
- **Existing mechanisms retained**: PostgreSQL operation receipts, optimistic revisions, conservative offline replay, assistant drafts, translations, schedule, files, S3, PWA and all build.9 features.
- **Only audited**: Section 11. These requirements must not be marked absent or complete merely because a file with a relevant name is found. See [`V8_COMPLETENESS_AUDIT.csv`](V8_COMPLETENESS_AUDIT.csv) for every requirement ID and candidate source.
- **Not simulated**: Section 12 (Proxmox/LXC resources, IP/DNS/TLS changes, PostgreSQL/S3 deployment, boot automation or AP2_FIN).

## 10.1 Import, YAML and HTTP boundaries — `AP2_LIMITE_*`

An allocation-free `shared/core/src/file/limitGuards.ts` centralizes **inclusive** checks: 16,384 declarations/file, 1,048,576 expanded steps/plan, 67,108,864 combined YAML bytes and 134,217,728 HTTP bytes. `build.ts` counts expanded `repeat` items before materialization and retains the exact total in rejection diagnostics; `load.ts` rejects too many declarations per part. `api/src/http/routes/plan.ts` now **caps** its JSON body limit to the gateway's 128 MiB maximum rather than advertising more than the proxy will accept. The gateway and the YAML limits remain distinct.

**Executed**: `scripts/test-import-boundaries-native.mjs` verifies the inclusive arithmetic boundaries and that the live source references the guards, including the implicit unlimited internal load mode. **Not executed**: a real 16,384-item complete import, one-million-item materialization, exact 64 MiB YAML decode and 128 MiB multipart/JSON transfer via Nginx, or measured memory bounds. Real multipart handling is dependent on the supported HTTP upload contract (`files[]` JSON / base64); do not assume generic RFC 7578 form-data is implemented. Do not mark the large-scale acceptance complete.

## 10.2 Database writes — `AP2_DB_ESCRITURAS`

Existing transactions, versioned writes, operation IDs and receipts remain intact. `api/test/ops.test.ts`, `api/test/plan.test.ts` and `api/test/selection.test.ts` provide PGlite-backed regression coverage when dependencies are available. `backup/restore.sh` already rotates the offline epoch and token version during a restore. **Not executed**: a PostgreSQL cluster shared by two API replicas on distinct physical hosts, a hostile commit/failover boundary, S3+database dual writes, or a restore during pending offline replay. Single-host or in-process tests cannot certify multi-host durability.

## 10.3 External API — `AP2_API_CONTRATO`

The implementation's public HTTP contract is described in [`API_CLIENT_GUIDE.md`](API_CLIENT_GUIDE.md): bearer and cookie sessions, update revisions, `X-Op-Id`, receipts, retry conditions, conflict codes, CORS/CSRF boundaries, offline epoch and format constraints. Added `api/test/external-api-contract.test.ts` (PGlite, real Fastify injection but no React). For an independently running gateway use:

```bash
ACTION_PLAN_BASE_URL=https://plan.example.net npm run qa:api:smoke
ACTION_PLAN_BASE_URL=https://plan.example.net ACTION_PLAN_API_TOKEN='YOUR_PERSONAL_TOKEN' npm run qa:api:smoke
```

This smoke check is read-only, requires a real instance, and is not automatically run without that URL and token. No external API compatibility guarantee can be inferred from static route inspection alone.

## 10.4 Environment variants — `AP2_ENV_EJEMPLO`

`example.env` and `template.env` remain identical. Added `api/test/env-variants.test.ts` for PostgreSQL URL/TLS, external S3, separate CORS origins, invalid values and hard limits. Existing environment and Docker secrets checks remain. **Not executed**: a real remote PostgreSQL connection, backup replica or real external S3 transaction, and independent frontend/API gateways and SMTP provider delivery. These require disposable external services. No secret should be bundled into production images: `.dockerignore` excludes `.env`, key files and certificates.

## 10.5 Offline synchronization — `AP2_OFFLINE_*`

Previous code used `navigator.locks` when available but could run two reconcilers concurrently otherwise. Added a versioned IndexedDB **account-scoped replay lease** with atomic `readwrite` acquisition, ownership and renewal checks, bounded expiry and fail-closed behavior. Both Web Locks and fallback paths now acquire the same IndexedDB lease, so they cannot bypass one another. The replay function validates ownership before sending each operation. IndexedDB connections handle future schema version changes by closing the old handle. `scripts/test-replay-lease-native.mjs`, `web/test/replay-lease.test.ts` and the existing `web/test/offline-progress.test.ts` cover lease logic and conservative replay paths; `scripts/test-connection-native.mjs` checks **six hours inclusive; six hours plus 1 ms excluded**.

**Limitations**: lease ownership can expire during a slow network call; server-side idempotency and receipts are still mandatory. Neither a pure lease test nor two injected Fastify clients prove the actual IndexedDB two-tab transaction serializability or service-worker cold start. The queue must remain unchanged on compatible-but-unresolved conflicts; do not silently rebase unproven field changes. Real two-tab/two-device E2E and restore epoch tests remain pending.

## 10.6 Assistant drafts — `AP2_DOC_BORRADORES`

Existing PostgreSQL/IndexedDB dual storage, optimistic revision, account/plan scoping and conflict handling were preserved. Existing API/web tests are maintained. **Not executed**: actual installed PWA relaunch, browser failure between local and remote writes, two-tabs dirty-draft races and literal preservation through a real downloaded DOCX in every locale. These are not certified by source inspection.

## 10.7 AI suggestions — `AP2_DOC_SUGERENCIAS`

Existing 20 create + 20 update placeholders per locale remain. No business-data mutation is made by selecting a placeholder. Existing tests verify counts, uniqueness and deterministic selection. **Not executed**: browser session distribution across launches and actual placeholder disappearance when typing/restoring local drafts in all 14 variants.

## 10.8 Languages — `AP2_IDIOMAS_TRES`

No language was removed. The existing Spanish, English, Portuguese, French and optional regional variants are retained despite the contradictory three-language wording. Existing locale shape tests remain. A full screenshot and keyboard/spacing audit on each device, fallback checks and physical flag/name validation are not executed.

## 10.9 Kanban — `AP2_KANBAN_*`

Existing unlimited business lists, status filters, progressively rendered cards, drag/drop and selectors remain. Added local display state, scoped to account/plan/tab, with validated pagination and filter. On state updates, the UI attempts to restore focus to the moved card; a rejected transition must leave the authoritative state unchanged. Added `web/test/kanban-device.test.ts` and native pure tests.

**Not executed**: large-card DOM load and drag performance, two-device reconciliation, assistive technology testing, and real conflict focus restoration. There is no claim that arbitrary exception-required transitions can be done by normal drag.

## 10.10 Tests, measured coverage, CI and Docker — `AP2_QA_*`, `AP2_TEST_*`

Build.10 adds GitHub Actions workflow `.github/workflows/quality.yml` (at repository root). Both API and web Dockerfiles now copy all relevant sources and run `npm run typecheck`, **the whole** `npm test`, `npm run coverage`, and a coverage evidence collector before the production build stage. No reduced sample suite or fabricated coverage percentage is used. The collector writes `App/reports/coverage-evidence.json` with real lines/functions/branches/statements totals; it fails if any workspace report is missing. CI repeats the full test suite twice to surface intermittent failures, and uploads measured coverage plus the requirement matrix as build artifacts.

### Commands on a clean development machine

```bash
cd App
npm ci --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run build
docker build -f api/Dockerfile --target app -t action-plan-api:qa .
docker build -f web/Dockerfile --target app -t action-plan-web:qa .
```

**No full Vitest/typecheck/build run has been confirmed in the analysis container** because the npm registry and required packages are unavailable. Docker was unavailable here. `npm run qa:api:smoke` also requires a live gateway. The CI workflow and Dockerfiles have been **authored, not observed passing**. The workflow is not a replacement for actual physical-device or two-host acceptance. Full real-browser E2E remains unimplemented as an automated passing gate; mark `AP2_TEST_E2E` pending. There is no source evidence for a measured performance limit for one million rendered nodes.

### Evidence classification

| Type | Evidence | Status in this build |
| --- | --- | --- |
| Allocation-free arithmetic bounds | Native Node tests | Executed |
| Replay lease ownership and exact six-hour logic | Native Node tests | Executed |
| Existing native core regressions | Node tests, with temporary workspace symlinks where required | Executed |
| Documentation/env consistency | Local Node checks | Executed |
| Syntax of TS/TSX | Local TypeScript parser (not type checker) | Executed |
| Real Fastify/PGlite, browser Vitest, external config tests | Added/preserved test files | **Not executed** |
| Measured coverage reports | CI script, requires full dependencies | **Not measured** |
| Docker QA stages and Actions workflow | Source reviewed | **Not executed** |
| 64 MiB/128 MiB network transfer, million-node import | Requires measured acceptance environment | **Not executed** |
| Two-host PostgreSQL/S3 failure and restore | Requires real infrastructure | **Not executed** |
| Browser/PWA E2E including real IndexedDB tabs | Requires real browser and running app | **Not executed** |

## Section 11: audit, not assumption

See the **85-ID** [`V8_COMPLETENESS_AUDIT.csv`](V8_COMPLETENESS_AUDIT.csv) for all IDs in sections 10 and 11, with candidate source paths verified to exist. A candidate file does not mean a requirement is met; every row is marked `PARTIAL_SOURCE_PRESENT__ACCEPTANCE_PENDING` or `NO_DIRECT_SOURCE_VERIFIED` rather than inventing a completed status. `V8_REQUIREMENTS.csv` is also updated for the touched section-10 requirements, maintaining explicit `PARTIAL` statuses. All other existing statuses remain unchanged.

## Section 12: excluded operational procedures

No Proxmox host was contacted; no LXC/VM was cloned, started or re-IPed; no production domain, DNS, TLS, reverse proxy, S3 bucket or database was modified. `AP2_FIN` remains **not done**. The source continues to use Docker Compose; no Docker Swarm feature was added.
