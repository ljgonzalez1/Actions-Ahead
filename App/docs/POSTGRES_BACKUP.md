# PostgreSQL backup: incremental logical replication

This implementation uses **Docker Compose**, not Docker Swarm. The `backup` profile is optional. The normal single-host app still starts with `postgres,s3`. Source and backup **must be different PostgreSQL clusters** (separate system identifiers). They may initially be on the same physical host, but that does not protect against host loss; place the backup cluster on separate storage/host for such protection.

## Design and durability

- `backup-db` is a separate PostgreSQL 18 server. `backup/worker.sh` is a dedicated process using PostgreSQL's built-in **logical publication/subscription**, not periodic full database dumps. PostgreSQL's WAL applies only committed transactions, in commit order. Logical replication's slot and subscriber origin persist their positions after restarts; replay is idempotent at the replication protocol level.
- Initial sync is PostgreSQL's transactionally consistent subscription table copy. For normal restarts the worker retains the same subscription and slot; it does not re-copy already applied rows. Its durable checkpoint belongs to PostgreSQL, not to an application-maintained sequence assigned before commit.
- `backup/source.sql` installs an **AFTER STATEMENT** trigger on application tables. PostgreSQL commits `NOTIFY` and the append-only backup activity record *only when its transaction commits*. This records actual write activity, including updates performed by multiple API replicas. The backup metadata itself is excluded from the publication.
- After the last observed write, the worker waits `BACKUP_IDLE_S` seconds (default **5**) before letting the subscriber catch up. `BACKUP_MAX_DELAY_S` (default **300**) bounds this wait during sustained writes. This timing is measured by the worker's observations, with approximately one-second polling precision, **not an exact five-second-after-commit real-time guarantee**. PostgreSQL's WAL—not the timer—determines transaction ordering.
- The worker uses the logical slot's `confirmed_flush_lsn`, tracks retained WAL and reports the timestamp of the last replicated checkpoint. API maintenance independently detects stale backup progress if the worker stops, updating the administrator's status. Excessive WAL retention is warned about, not silently discarded.
- Application data is the only replicated content. Sequences and DDL are **not** propagated by PostgreSQL logical replication. Backup rebuilds and restoration repair sequences; migrate the subscriber's schema or reclone after changing application tables. The initial schema must already have primary keys/replica identity for updated or deleted rows.
- S3 object bytes are **not** included in the PostgreSQL replica. Back up and verify S3 separately. All objects referenced by a restored snapshot must exist and be authorized.

## Setup

Use dedicated non-example passwords. In the deployment environment set:

```env
COMPOSE_PROFILES=postgres,s3,backup
DB_HOST=db
DB_NAME=plan
DB_USER=plan
DB_PASSWORD=REPLACE_WITH_SOURCE_SECRET
BACKUP_DB_NAME=plan_backup
BACKUP_DB_USER=plan_backup
BACKUP_DB_PASSWORD=REPLACE_WITH_DISTINCT_BACKUP_SECRET
BACKUP_CONFIRM_TARGET=backup-db:5432/plan_backup
BACKUP_IDLE_S=5
BACKUP_MAX_DELAY_S=300
BACKUP_WAL_WARN_BYTES=1073741824
BACKUP_SOURCE_SSLMODE=disable
BACKUP_TARGET_SSLMODE=disable
```

If the source is remote, enable `wal_level=logical`, sufficient `max_replication_slots` and `max_wal_senders`, a publication/replication-capable role and `pg_hba.conf` access from the subscriber. Configure TLS with certificate verification and use dedicated, least-privilege accounts where possible. Do not select the primary server as the backup server. The bundled default PostgreSQL image enables logical WAL. The worker requires `pg_dump`, `psql`, `createdb` and suitable creation/replication rights.

Run `docker compose up -d --build` and inspect `docker compose logs -f backup`. The administrative PostgreSQL backup panel queries the source's monitoring rows; it never accepts a database name or SQL from the browser. Its enable/disable action uses a generation precondition to reject stale concurrent changes.

## Enabling/disabling and recloning

Disable first pauses and drops the subscription to release the source WAL slot. **No further changes are copied while disabled**. A new enable performs a complete initial copy via `backup/reclone.sh` in a **candidate database**, verifies table synchronisation and a WAL checkpoint, then promotes it. The previously verified database is retained as `<BACKUP_DB_NAME>_previous` and must be inspected and removed by an operator when it is no longer required. Do not re-enable the same old slot after a disabled period: this would leave an untracked gap.

A failed candidate is never promoted. Candidate and previous database names must not already exist; investigate before retrying rather than blindly deleting a recovery point. Verify the backing S3 inventory independently.

## Administrator alerts

The panel can request a short-lived eight-digit challenge, sent to the configured `ADMIN_EMAIL` via the configured SMTP sender. It accepts at most five guesses and binds successful verification to the current SMTP host, credentials, security mode, sender and administrator email address. A change invalidates verification. The code is never returned over HTTP. The request endpoint queues the message rather than waiting for delivery; a missing code indicates a mail delivery failure.

If a backup remains stalled, the API's maintenance loop claims at most **one alert attempt for each six-hour interval** from the start of that stall. Unique claims are persisted in the source PostgreSQL database across restarts and API replicas. SMTP's response can be ambiguous after successful delivery; to avoid duplicates the code deliberately uses **at-most-once delivery attempts**, so the system cannot guarantee that every reminder reaches the inbox when SMTP fails. The dashboard and logs remain authoritative for failures. Disabling or recovering the backup prevents subsequent alert attempts. SMTP remains opt-in.

## Restoring the primary database — OFFLINE operation

A restore **must not run with API processes or the backup worker active**. The dashboard intentionally cannot invoke a destructive online restore. An operator must first stop every API and gateway instance and the worker and verify no database clients remain connected. Determine the backup checkpoint and explicitly accept the loss of changes later than that point. Verify S3 objects separately and preserve working volumes.

The offline script `backup/restore.sh` refuses to act without all of the following:

1. Source and backup are different PostgreSQL clusters.
2. The last backup status was `available` and its subscriber is fully synchronised and paused.
3. The API and worker were stopped; no clients are connected to the primary.
4. The operator has reviewed the checkpoint and provided matching `BACKUP_RESTORE_EXPECT_LSN`.
5. A distinct candidate and previous primary database name are free.
6. The operator sets `BACKUP_RESTORE_CONFIRM=restore:plan:from:plan_backup` and `BACKUP_RESTORE_S3_VERIFIED=yes` **only after verification**.

Using the backup container's PostgreSQL tools and environment, run the script in a controlled maintenance session. It creates a *new* candidate primary database, imports the verified backup using `pg_restore --single-transaction --exit-on-error`, checks required tables, resets copied sequences, increases account token versions, and changes the `offline_epoch` signing secret. It then blocks new connections, confirms no active primary clients, and swaps database names. The old primary survives as `<DB_NAME>_pre_restore` for rollback. When the script fails before promotion the old primary remains unchanged. In the unlikely event of a failure between the two database-name changes, inspect and manually recover from the preserved original before opening traffic. No DNS, app containers or source passwords are mutated by this script.

**Important:** a script-driven database swap is not equivalent to an online, fully coordinated restore across multiple independent API hosts. The operational stop/start barrier is mandatory. A changed epoch invalidates existing offline progress anchors; restored JWT sessions are invalidated by increasing `token_version`. Other client operations must obtain a new session and revision. The backup remains disabled until a clean reclone has been performed and verified.

Do not use `docker compose down -v`. Keep `.env` mode 0600 and preserve separate verified copies of its secrets.

## Verification matrix

- `npm run test:backup`: scripts, destination confirmation, no Swarm dependency, and fail-closed controls (runs without Docker).
- `npm test -w api -- backup-control.test.ts`: account authorization, generation races, verification code, at-most-once alert claims and disable/recovery cases (PGlite).
- `backup/test/postgres-integration.sh`: optional **real PostgreSQL** transaction/rollback/replication test; run only with disposable source and subscriber installations.
- Required before production: two simultaneous writers, a source transaction that aborts, fail after commit before acknowledgement, worker restart, prolonged active writes, WAL backlog, missing subscriber and rejoin, incompatible DDL, reclone interruption, restoration rollback, S3 inventory check, and six-hour notifications with a verified SMTP test server.

No real PostgreSQL, S3, SMTP or Docker integration was executed in the artifact construction environment. Passing static tests does **not** certify recovery safety. Do not enable production restore until the integration matrix and a complete restore drill have passed.

The worker reports initialisation only when a subscription must be created. Repeated messages during monitoring do not imply reinitialisation. Reclone operations invoke `reclone.sh` through `/bin/sh` because Compose mounts the backup scripts read-only and executable file mode is not required. Inspect both `backup` and `backup-db` logs and the dashboard `available` state before considering a backup healthy.
