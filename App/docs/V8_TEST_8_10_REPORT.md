# Build 18 — Additional PostgreSQL, S3, avatar, SMTP, and account-security tests

This is an incremental update of **build 17**. No coverage thresholds were reduced and no existing test family was removed. The purpose of this change is to add executable regression scenarios, distinguish test doubles from real infrastructure, and record important gaps rather than create green placeholder tests.

## New files and changes

| Location | Test purpose | Evidence in this build |
|---|---|---|
| `backup/test/guards-behavior.test.mjs` | Execute backup, reclone and restore preconditions with fail-closed fake commands; no real databases contacted | **7/7 passed here** |
| `backup/test/postgres-integration.sh` | Optional real committed/aborted writes, reversed transaction starts, replication into independent PostgreSQL, confirmed WAL checkpoint | **Not executed here**; requires two isolated real PostgreSQL clusters and running replication worker |
| `api/test/backup-alert-boundaries.test.ts` | Six-hour exact boundary, next interval, no duplicate after simulated restart/two senders, verified SMTP, disable/recover, generation conflicts | Authored; **Vitest execution not available here** |
| `api/test/s3-failure-matrix.test.ts` | S3 404, 403, HTTP 500/502/503/504 bounded retries, network recovery, permanent failure, signature/body integrity, denied bucket creation | Authored; not executed here |
| `api/test/attachment-integrity-extended.test.ts` | Image transparency, no enlargement, EXIF orientation, separate 160px thumbnail, SHA-256 for stored file and thumbnail, timestamps/unique keys, interrupted S3 upload cleanup | Authored; not executed here |
| `api/test/avatars-extended.test.ts` | Registration without photo, forged image bytes, oversized upload, cross-session visibility, concurrent CAS updates, admin-own-avatar editing, user isolation | Authored; not executed here |
| `api/test/admin-smtp.test.ts` | Additional expired/reused codes, independent verification invalidation by sender/host/credentials, competing administrators | Authored; not executed here |
| `api/test/reset-invalidation.test.ts` | Additional simultaneous/single-use redeem, expiry, tampering, unknown-account uniformity, request rate limiting, frozen accounts | Authored; not executed here |
| `api/test/real-infrastructure.test.ts` | New real S3 multi-user prefix test, shared JWT across two independent APIs, same idempotent receipt across replicas, surviving API after shutting down the other | Runs only in the disposable Docker QA environment; not executed here |
| `api/src/http/routes/attachments.ts` | Allow authenticated administrator to upload/remove **their own** avatar using the existing revision check | Source correction; requires Vitest verification |

**Regression note:** Existing `api/test/avatars.test.ts`, `api/test/attachments.test.ts`, `api/test/accounts.test.ts`, `api/test/admin-smtp.test.ts`, `api/test/reset-invalidation.test.ts`, `api/test/backup-control.test.ts`, `api/test/s3.test.ts`, and `backup/test/scripts.test.mjs` are preserved.

## Requirement assessment

**8.1 Incremental backup:** rollback exclusion, commit visibility, out-of-start-order transactions and durable checkpoint checks are added in the *opt-in real PostgreSQL integration script*. The existing worker statically declares a 5-second idle debounce and a maximum-delay gate. **Worker restart during read/apply, sustained load, idempotent redelivery, checkpoint preservation on incompatible schema, and recovery after correction are not yet instrumented end-to-end.** Do not claim these scenarios passed.

**8.2 Backup administration:** tests exercise generation compare-and-set, disabled restore rejection, exact restore target confirmation and WAL checkpoint confirmation before any destructive SQL. Real reclone while writes continue, interrupted/resumed reclone, a successful restore, a failed restore retaining the old database, and a two-process write barrier during restore still require a disposable two-cluster chaos harness. `backup/restore.sh` is a separate operator-run workflow, not an HTTP restore endpoint. Confirming an offline draft after restore is a browser E2E case still pending.

**8.3 Alerts:** exact first/second six-hour windows, persisted claims, SMTP verification, disabled backup/mail, recovery and stale generation are newly tested with a simulated stalled backup and real PostgreSQL-like transactions in PGlite; an actual SMTP sink is tested elsewhere in the QA environment. These alert tests are **not** a proof that replication is healthy.

**8.4 Availability:** the Docker QA suite exercises two independent Fastify APIs sharing real PostgreSQL and S3, cross-replica session authentication, persistent operation receipts and the surviving API after the second is closed. **A gateway or physical host outage, dynamic rerouting and returning a replica after an image upgrade are not modeled by the current Compose QA topology.** Failover of a physical machine cannot be certified by stopping an in-process API instance.

**9.1 Storage:** new S3 protocol-failure tests plus actual S3-compatible-service tests cover permissions, missing keys, retries, per-user storage keys, exact bytes and recovery. The physical QA endpoint is the bundled S3-compatible server, **not AWS S3 or MinIO**. The TLS endpoint is tested with an in-process signed-URL double, **not an internet TLS handshake**. AWS IAM policies, a separately deployed MinIO instance, live TLS credentials, transactional failure *after* S3 upload but *before* SQL commit, concurrent cleanup/reference insertion, and archived-file retention are not yet covered with live fault injection.

**9.2 Images:** existing tests cover 2048×2048, quality 95, thumbnail dimensions and non-enlargement. New tests cover transparent source, true EXIF rotation and separate file/thumbnail hashes. The server rejects oversized resulting images instead of recompressing below configured quality; a high-entropy image that specifically triggers the `maxBytes` result gate is not yet tested.

**9.3 Avatars:** existing tests cover request/approval/rejection, replacement CAS, old-object preservation on S3 failure and orphan retention. New tests cover registration without avatar, forged bytes, size failure, concurrent replacements, cross-session visibility and administrator's **own avatar** at the API. Browser preview/remove interactions and admin UI integration are **not yet asserted by a browser test**; back-end authorization does not prove that the admin UI exposes the editor.

**10.1 SMTP:** existing tests cover privileged access, encrypted storage, verification, lockout, one-time delivery and no secret echo in HTTP responses. New tests cover expired/reused codes, sender/host/credential changes and concurrent edits. Production log redaction under every SMTP exception and SMTP disable during queued delivery need dedicated fault injection.

**10.2 Password reset:** existing tests cover credential-change invalidation, freeze/unfreeze, verified-mail preconditions and multi-token cancellation. New tests cover single-use concurrent redeem, expiration, malformed/tampered token, uniform unknown account response, rate limiting and frozen accounts. A race where a reset request has acquired the row lock before a concurrent password change needs a *real PostgreSQL* two-connection test, and log scanning for token exposure has not yet been added.

## How to execute

Within `App/` on a host with npm packages available:

```bash
npm ci --no-fund --ignore-scripts
npm run typecheck
npm run test:backup
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

Run the opt-in replication script **only** against two independent *disposable* PostgreSQL clusters with the subscription/worker already provisioned and synchronized:

```bash
BACKUP_TEST_DISPOSABLE=yes sh backup/test/postgres-integration.sh
```

The script intentionally requires `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `BACKUP_HOST`, `BACKUP_DB_NAME`, `BACKUP_DB_USER`, `BACKUP_DB_PASSWORD` (and optionally ports/SSL). Never fill those variables with production endpoints. The script writes uniquely named test keys and waits for actual replication and checkpoint confirmation. It must **not** be automatically enabled in a deployment.

## Local verification for this package

- `node --test backup/test/*.test.mjs`: **12 tests passed**.
- Focused Docker/quality native checks: **17 tests passed**.
- Global TypeScript parser: **446 `.ts`/`.tsx` files parsed, zero syntax diagnostics**.
- **Not run:** TypeScript semantic typecheck, Vitest, coverage measurement, actual Docker QA, real PostgreSQL replication, AWS S3, or physical failover. Their results must not be inferred from parse-only validation.
