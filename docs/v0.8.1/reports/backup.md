# Action Plan v0.8.1 · area report: PostgreSQL backup (`area/backup`)

Scope: `AP2_BACKUP_SYNC`, `AP2_BACKUP_RESTAURAR`, `AP2_BACKUP_RECLONAR`, `AP2_BACKUP_ALERTAS`,
`AP2_BACKUP_CORREO`, `AP2_BACKUP_TOGGLE`, the backup rows of the acceptance matrix (section 10:
"PostgreSQL y respaldo": debounce of 5 s, rollback, checkpoint, lost acknowledgement, rebuild, restore,
alerts per interval) and the retention provider the S3 purge (`AP2_S3_RECORTAR`) needs.

Branch state (after merging `main` at 19103c5): `npm run typecheck` clean; `npm test` green on every
workspace (core 197, i18n 86 including the regional-usage test, backend 234, app 255 + 1 skipped).
Of these, 52 backend and 5 app tests are this area's. No new dependency.

## Status per step

| Step | Status | Notes |
| --- | --- | --- |
| `AP2_BACKUP_SYNC` | Done | Trigger journal with a commit-time sequence (design (b), below). Committed changes only, commit order, every replica, durable; 5 s idle window restarted by every observed commit; optional `BACKUP_MAX_WAIT_MS` cap; idempotent batches; checkpoint advanced in the same backup transaction as the batch; resume after crash/restart/lost answer; panel shows last good copy and pending changes. |
| `AP2_BACKUP_ALERTAS` | Done | A failed batch keeps the checkpoint and records an incident (code, SQLSTATE, checkpoint, failed sequence, table, column, constraint, operation, masked key, start of the stall, last success, diagnostic id). No row values anywhere (PostgreSQL messages are dropped). Panel: pending / blocked / recovered. Retry ("Retry now" or automatic every 5 min) resumes from the same checkpoint. |
| `AP2_BACKUP_CORREO` | Done (real e-mail not verified) | Durable queue `backup_alerts`, key `<incident>:<interval>`; one e-mail per 6-hour interval counted from the start of the stall; dedup across workers and restarts (claim `pending → sending`, at-most-once); waits while mail is not ready; intervals that ended unsent expire; recovery or disable cancels. Port `AdminAlertSender` + adapter over today's `mailer.ts`. No real SMTP was used. |
| `AP2_BACKUP_TOGGLE` | Done | States `disabled · rebuilding · available` in `backup_state` (main DB). Disable stops copy (a batch in progress is rolled back at its pre-commit check), alerts and restore, removes the capture and empties the journal. Enable drops and recreates the backup tables with a full consistent clone; restore only after the clone is verified. Enable twice = same task. A failed rebuild stays `rebuilding` with its error; enabling again retries it. |
| `AP2_BACKUP_RECLONAR` | Changed | v0.8.1: there is no separate «clone again» action. While it is on, the backup copies only the committed transactions; the copy is rebuilt (typed confirmation of the target database name; consistent snapshot + capture position; staging schema, verification with row counts and order-independent checksums, atomic swap with the new checkpoint; writes during the clone replayed afterwards) only when the backup is turned off and on again. A failure only touches the backup DB. |
| `AP2_BACKUP_RESTAURAR` | Done | Preview of the point and of the changes lost; explicit confirmation (`acknowledgeLoss` + the exact point); candidate schema validated (rows/checksums, schema, 64-char uids, an admin account, sequences, S3 references); write barrier for all replicas (HTTP row + DB advisory lock) with the worker paused; one transaction switches the tables, installs the capture, verifies, empties the discarded journal, rotates the sync epoch and closes the task; return point kept; any failure leaves the main DB exactly as it was. |
| Retention for `AP2_S3_RECORTAR` | Done (provider only) | `BackupRetention.listObjectKeysNeededByBackup()`; the purge itself belongs to the services area. |

## Capture design and why

Chosen: **(b) a transactional journal whose sequence is drawn at commit time.**

- A row trigger (`AFTER INSERT/UPDATE/DELETE … FOR EACH ROW`) on every replicated table writes, in
  the same transaction, one `backup_journal` row (table, op, old/new primary key as JSON, whole new
  row as JSON) and once per transaction a marker in `backup_txn` (a transaction-local GUC avoids a
  second insert; it reverts with a rolled-back savepoint, like the rows). A statement trigger
  journals `TRUNCATE`.
- A `DEFERRABLE INITIALLY DEFERRED` constraint trigger on the marker runs at `COMMIT`, takes the
  global transaction-scoped advisory lock `(0x504C4E38, 1)` and only then draws `nextval` into
  `backup_txn.commit_seq`. The lock is released after the transaction is committed **and visible**,
  so a later sequence is drawn only after every smaller one is visible or aborted: the order is the
  commit order, and reading `commit_seq > checkpoint` never misses a transaction that becomes
  visible later with a smaller number. Rolled-back transactions leave nothing.
- The same trigger is the database half of the restore barrier: it needs `(0x504C4E38, 2)` in
  shared mode, which a restore holds exclusively.

Why not logical decoding: it needs `wal_level=logical`, a replication slot to monitor (retained WAL
can fill the disk when the worker is down), superuser/replication privileges that managed
PostgreSQL restricts, and a consistent snapshot export only available through the replication
protocol — none of which can run in PGlite, so the logic could not be tested here. The journal
runs on any PostgreSQL ≥ 11 (and in PGlite), is ordinary data (backed up, inspected, pruned with
SQL) and retention is bounded by the worker pruning after each batch. Cost: every write
transaction serializes for the few microseconds of its commit trigger, and writes the row image
twice (table + journal). Documented below.

Applying: a batch is whole source transactions (≤ 1000 txns / 5000 rows / 32 MiB, a transaction is
never split) in one backup transaction: lock the checkpoint row and compare it (generation and
sequence; if it already moved — lost answer, another worker — nothing is applied again), check
the backup schema, apply journal rows in order grouped in set-based statements (`INSERT … SELECT
FROM jsonb_populate_recordset … ON CONFLICT DO UPDATE` / `DELETE … USING`), verify each statement
(rows contain their images, deleted keys gone), advance the checkpoint, re-check the state
(disabled? a task waiting?) and commit. A rejected statement is replayed row by row under
savepoints to locate the failing row. JSON images go from the main DB to the backup DB as text
(no JavaScript number precision loss).

Clone: capture installed first (its DDL waits for transactions writing those tables), then a
`REPEATABLE READ READ ONLY` snapshot whose capture position is `max(commit_seq)` (or the pruned
watermark): every transaction ≤ P is in the snapshot, every later one is not, so the journal after
P is exactly what to replay.

## Files

Backend (new): `src/backend/src/backup/` — `config.ts` (BACKUP_* parsing), `tables.ts`
(replicated tables, schema-qualified DDL, checksums, fingerprint), `capture.ts` (triggers, journal
reads, prune, snapshot position), `apply.ts` (batches), `checkpoint.ts` (backup DB checkpoint),
`clone.ts`, `restore.ts`, `state.ts` (state machine, tasks, incidents), `alerts.ts` (port + queue),
`mail.ts` (mailer adapter + e-mail text), `idle.ts` (idle window), `failure.ts` (value-free errors,
masked keys), `retention.ts`, `service.ts` (what the API does), `worker.ts`;
`src/backend/src/services/maintenance.ts` (write barrier); `src/backend/src/http/routes/backup.ts`.

Shared (new): `shared/config/src/backup.ts` (`BACKUP` tunables), `shared/core/src/backup.ts`
(panel contract types), `shared/i18n/messages/areas/backup.ts` (`m.areas.backup`, five locales).

App (new): `src/app/src/app/backup.ts` (calls + panel decisions), `src/app/src/views/admin/BackupPanel.tsx`.

Minimal edits outside the area (for the integrator):
- `backend/src/db/schema.ts`: `BACKUP_TABLES` (7 tables) + `BACKUP_TABLE_NAMES`, spread into `TABLES`; `Database` types.
- `backend/src/config/env.ts`: `sslFrom` exported with a variable name; `ServerConfig.backup` (= `loadBackupConfig(env, db)`).
- `backend/src/db/portable.ts`: `db:export/import` skip the backup tables.
- `backend/src/http/app.ts`: `installMaintenanceGate`, error handler maps SQLSTATE PM503, `backupRoutes`.
- `backend/src/http/answer.ts`: `errorAnswer` maps PM503 (kept answers of `X-Op-Id` changes).
- `backend/src/http/context.ts` + `wiring.ts`: `AppDeps.pgBackup`, `AppDeps.maintenance`; `createServices(…, { backupDb })` for tests.
- `backend/src/cli/commands.ts` + `index.ts`: command `backup`; `serve` closes the backup service on shutdown.
- `backend/package.json` (`test:docker`), `backend/tsconfig.json` (`test-docker`), new `backend/vitest.docker.config.ts`.
- `shared/core/src/api.ts`: error codes `maintenance`, `backup-unavailable`, `backup-conflict`, `backup-confirm`; their `errors.*` entries in the five `messages/<locale>.ts`.
- `shared/config/src/index.ts`, `shared/core/src/index.ts`, `shared/i18n/messages/areas/index.ts`: one export line each.
- `app/src/app/api.ts`: `json` exported; `app/src/views/admin/AdminApp.tsx`: a «Backup» tab (`shield` icon).

## Tables

Main DB (in `schema.ts`, never replicated nor restored): `backup_txn`, `backup_journal`,
`backup_state` (row `main`: mode, generation, verified_at, checkpoint mirror, pruned watermark,
retry request, worker lease/heartbeat), `backup_tasks`, `backup_incidents`, `backup_alerts`,
`maintenance_barrier`. Runtime objects created by the worker (not by the migration): sequence
`backup_commit_seq`, functions `plan_backup_capture`, `plan_backup_capture_truncate`,
`plan_backup_commit`, triggers `plan_backup_capture`/`plan_backup_truncate` on every replicated
table and `plan_backup_commit` on `backup_txn`. Restore schemas: `plan_restore_candidate`
(temporary), `plan_restore_return` (return point, kept until the next restore or "Discard").

Backup DB: `backup_checkpoint` (search-path schema), live copy in schema `plan_backup`, staging
`plan_backup_staging` during a clone. Every other table of `TABLES` (also future ones of other
areas) is replicated automatically; a new version's additive changes (tables, columns, indexes)
are applied to the backup by the worker when the schema fingerprint changes.

## Endpoints (admin only, rate limited like the other admin writes)

| Method | Path | Body | Answer |
| --- | --- | --- | --- |
| GET | `/api/admin/backup` | — | `BackupStatus` |
| POST | `/api/admin/backup/enable` | `{ confirmTarget }` | `{ task, status }` (idempotent) |
| POST | `/api/admin/backup/disable` | `{}` | `{ task: null, status }` (idempotent) |
| POST | `/api/admin/backup/retry` | `{}` | `{ task: null, status }` |
| GET | `/api/admin/backup/restore/preview` | — | `BackupRestorePreview` |
| POST | `/api/admin/backup/restore` | `{ point: { generation, seq }, acknowledgeLoss: true, allowMissingObjects? }` | `{ task, status }` |
| DELETE | `/api/admin/backup/return-point` | — | `{ task: null, status }` |

Errors: `backup-unavailable` (409, not configured), `backup-conflict` (409, `params.reason`:
`disabled`, `rebuilding`, `unverified`, `busy`, `point-changed`), `backup-confirm` (400,
`params.field`), `invalid-body`. Write barrier: every other write of every replica answers **503
`maintenance`** with `Retry-After: 30` and `params.retryMs` while a restore holds it; reads,
`/api/health` and `/api/admin/backup/*` keep working.

## Configuration

New `.env` variables (for `template.env`, infra area). All read at run time by `api` and `backup`:

| Variable | Meaning | Default |
| --- | --- | --- |
| `BACKUP_DATABASE_URL` | `postgres://user:password@host:5432/name`; overrides the fields | empty |
| `BACKUP_DB_HOST` | host of the backup PostgreSQL; **empty (and no URL) = feature unavailable** | empty |
| `BACKUP_DB_PORT` | port | 5432 |
| `BACKUP_DB_NAME` | database name (the admin types it to confirm) | `plan_backup` |
| `BACKUP_DB_USER` / `BACKUP_DB_PASSWORD` | credentials | `plan` / empty |
| `BACKUP_DB_SSL` | `false` · `true` · `require` · `aws-rds` | `false` |
| `BACKUP_DB_SSL_CA_FILE` | PEM of a private CA | empty |
| `BACKUP_DEBOUNCE_MS` | idle interval after the last commit (100–600000) | 5000 |
| `BACKUP_MAX_WAIT_MS` | cap under sustained load; empty/0 = off; ≥ debounce; never changes behaviour at rest | off |
| `BACKUP_ALERT_INTERVAL_H` | hours between e-mails of one stall (1–168) | 6 |

Validation stops the start with an actionable message: retired engine/URL scheme, stray
`BACKUP_DB_*` without a host, backup = main database (same host, port and name), bad SSL, unreadable
CA, out-of-range timings, cap shorter than the idle interval. Enabled/disabled is **not** in `.env`:
it is the admin toggle (default disabled on a new instance). Tunables: `shared/config/src/backup.ts`.

## Compose service for the infra engineer

```yaml
  backup:
    <<: *api                      # same image, env_file .env, read_only, tmpfs /tmp, no-new-privileges
    command: ["node", "server.mjs", "backup"]
    restart: on-failure           # exits 0 when BACKUP_* is empty (nothing to do, no restart loop)
    profiles: [backup]            # only when a backup database is configured
    deploy:
      replicas: 1                 # a second one is a safe standby (lease), not needed
    volumes:
      - ./data:/app/data
    networks: [data, backup-data, storage, egress]   # main DB, backup DB, S3 (restore checks objects), SMTP
    depends_on:
      migrate:
        condition: service_completed_successfully
      db-backup:
        condition: service_healthy
        required: false
    healthcheck:
      test: ["CMD-SHELL", "test -f /tmp/plan-backup.alive && [ $(( $(date +%s) - $(stat -c %Y /tmp/plan-backup.alive) )) -lt 60 ]"]
      interval: 15s
      timeout: 5s
      start_period: 40s
      retries: 4

  db-backup:                      # optional bundled backup PostgreSQL (or point BACKUP_* to an external one)
    image: postgres:18.6-trixie
    profiles: [backup]
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${BACKUP_DB_NAME:-plan_backup}
      POSTGRES_USER: ${BACKUP_DB_USER:-plan}
      POSTGRES_PASSWORD: ${BACKUP_DB_PASSWORD:-}
      TZ: ${TZ:-UTC}
    volumes:
      - pgbackup:/var/lib/postgresql
    networks: [backup-data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \"$${POSTGRES_USER}\" -d \"$${POSTGRES_DB}\""]
      interval: 5s
      timeout: 5s
      retries: 30
# networks: backup-data: { internal: true }   volumes: pgbackup:
```

The `api` service also needs the backup network (the S3 purge reads the retention list from the
backup DB) — or set the purge to fail closed when it cannot reach it (it does). The Dockerfile
`HEALTHCHECK` of the image (HTTP on 3001) must be overridden for this service as above.

PostgreSQL settings: **none special** — no `wal_level=logical`, no replication slots, no extensions.
Requirements: the main DB user is the owner of the app tables (it creates triggers and functions,
the same user `migrate` uses); the backup DB user may `CREATE SCHEMA` in its database. A restore
needs free space for one more copy of the replicated tables in the main DB (candidate, then
return point). Connections: worker = `DB_POOL_MAX` on the main DB + 4 on the backup DB; each API
replica opens at most 4 to the backup DB, only when the purge asks for retention.

Docker test stage: `npm run test:docker -w backend` with `TEST_PG_URL` and `TEST_PG_BACKUP_URL`
(two databases of a disposable PostgreSQL are enough); without them the file is skipped.

## Tests

| File | Tests | What |
| --- | --- | --- |
| `backend/test/backup/sync.test.ts` | 12 | capture install/remove; rollback and rolled-back savepoint excluded; updates, deletes, key change, truncate; commit order ≠ start order (journal level); statement grouping; 5 s window restarted by each write (4999 / 5000 ms edges); `BACKUP_MAX_WAIT_MS` under sustained load and unchanged at rest; pending/last copy in the panel; lost answer after commit (no reapply, journal pruned, mirror right); idempotent batch (refused by checkpoint, forced replay gives the same rows); crash mid-batch + takeover after the lease; restart resume |
| `backend/test/backup/idle.test.ts` | 4 | idle window edges, restart, cap; worker loop with **Vitest fake timers** (several writes → one batch 5 s after the last) |
| `backend/test/backup/incidents.test.ts` | 10 | schema mismatch (checkpoint kept, incident fields, no values, retry after fix → recovered); constraint error located with masked key, batch all-or-nothing; unreachable → pending → blocked after grace → recovers by itself; value-free error description and key masking; interval edges; **two 6-hour intervals with a fake clock, worker restart (no duplicate), recovery just before the third**; mail not ready → waits, sends within the interval, expired interval not sent late; rejected e-mail retried, error kept without the address; disable cancels; e-mail text per locale |
| `backend/test/backup/toggle.test.ts` | 8 | starts disabled; **enable twice** = one task; typed target name; **disable during a batch** (rolled back, checkpoint unchanged, capture removed, restore refused); re-enable drops and clones again (new generation); **failing then succeeding rebuild**; **off and on again with writes during the clone** replayed after; pressing «turn on» while on clones nothing; interrupted before the swap keeps the old copy |
| `backend/test/backup/restore.test.ts` | 8 | preview + confirmation rules; **restore success** (main = backup, return point, **epoch rotated**, capture on new tables, barrier down, copy resumes and both DBs end equal); **simulated failure in the switch** and before it (main identical, epoch unchanged, journal intact, no schemas left); missing S3 objects refused unless accepted; point moved after confirmation; restore left running by a dead worker closed as interrupted; retention provider (enabled, return point, disabled, busy, unreachable) |
| `backend/test/backup/http.test.ts` | 5 | routes without BACKUP_* (unavailable); admin only, typed name, idempotent enable/disable, audit; **barrier on the API write path** (503 + Retry-After + retryMs for writes, X-Op-Id changes and sign-in; reads and the panel work); expired barrier ignored; PM503 from the database answered the same way |
| `backend/test/backup/config.test.ts` | 5 | BACKUP_* parsing and every refusal at its edges |
| `backend/test-docker/backup.test.ts` | 6 | **real PostgreSQL**: two sessions committing in the opposite order of their start (same row: last commit wins in the backup); open transaction never skipped, rollback never copied; 6 sessions × 15 transactions on one row with rollbacks end equal; DB-level barrier: an in-flight write and a new one of another session fail at commit with PM503, reads work; clone with writes committed **during** its snapshot; restore while another session writes during the switch (refused with PM503, not lost silently), epoch rotated |
| `app/test/backup.test.ts` | 5 | actions per state, poll cadence, typed-name confirmation (cleaned), restore request, tones |

Executed: everything above. The real-PostgreSQL file was run on this machine against a throwaway
**PostgreSQL 16.11 (Homebrew, not Docker)** cluster: 6/6 passed, before and after merging `main`.
The infra test stage (`test-docker/run.sh`, two PostgreSQL 18.6 servers) sets the same two variables;
it was not run here. Also run by hand on that
cluster: `migrate`, `serve` and the `backup` worker as separate processes, the panel through the Vite
dev server in headless Chrome (Spanish, 1366×587 and 375×667): enable → clone → notes copied 5 s
after the last write → restore (later change lost, writes work after it, session kept) → a dropped
column in the backup → "Blocked" with table/column/diagnostic id → column restored → "Retry now" →
recovered. Screenshots are not committed.

## Integration points

- **Services (mail):** implement `AdminAlertSender` (`backend/src/backup/alerts.ts`: `isReady()` =
  admin has an e-mail and mail is enabled **and verified**; `send({ key, subject, text })` throws if
  not accepted) and pass it instead of `MailerAlertSender` in `cli/commands.ts` (`backupWorker`).
  Today: `mailer.ts` + the admin row's `users.email`, else `ADMIN_EMAIL`; verification = SMTP sign-in
  (cached 10 min).
- **Services (S3 purge):** call `deps.pgBackup.retention.listObjectKeysNeededByBackup(columns?)`
  right before deleting and keep every returned key. It throws `BackupRetentionError` (`busy` during
  a restore, `unreachable` when the backup DB cannot be read): the purge must then delete nothing.
  `S3_KEY_COLUMNS` (`backup/retention.ts`) lists the columns that hold object keys
  (`attachments.object_key`, `attachments.thumb_key`): add avatar/other key columns there; the
  restore uses the same list to check references.
- **Core / offline:** contract `503 maintenance` + `Retry-After` + `params.retryMs` for every write
  during a restore (keep the change, retry later); the restore rotates `sync_epoch`
  (`services/epoch.ts`, inside the switch transaction). I messaged the core engineer about the new
  error codes; no answer yet — if core defines its own maintenance code, unify at merge.
- **Infra:** compose services above, `template.env` variables (sent to the infra engineer with
  defaults and units), `BACKUP_DB_PASSWORD` and `BACKUP_DATABASE_URL` in `SECRET_FILE_VARIABLES`
  (not on `main` yet), `test:docker` in the Docker test stage (the test user needs CREATE on both
  databases). `BackupFiles` (tasks.<user>.yaml) is not part of this area.
- **Offline:** the restore rotates the epoch inside the switch transaction. Suggested to the
  offline engineer to re-read the epoch inside the write transaction after the account lock, which
  closes the window of a request that read the old epoch just before the barrier.
- **Activity log labels:** new audit actions `backup-enable`, `backup-disable`,
  `backup-retry`, `backup-restore`, `backup-return-point` (the log shows the raw action unless
  `lib/activity.ts` gets labels).

## Known limitations

- Every write transaction serializes on the commit-order lock for the duration of its commit
  (microseconds); very high write rates would feel it. Row images are written twice; a large
  plan document (`plans.document`, up to 64 MiB) is journaled whole on each save.
- Additive schema changes of a new version are applied to the backup automatically; a migration
  that drops or renames columns shows up as `schema-mismatch`/`verify-mismatch` and needs the
  backup turned off and on again (the only way it is rebuilt).
- If the capture triggers go missing while available (manual DDL), the worker reinstalls them and
  opens a `capture-missing` incident that only turning it off and on again (a new clone), a restore or a disable resolves.
- Commits are observed by polling every 500 ms: the idle window ends up to one poll late.
- Alert e-mails are at most once: a worker killed while talking to the mail server does not resend
  that interval (`unknown`). The queue is checked every 15 s.
- Disable during a batch: the worker re-checks the state right before the commit; a disable that
  lands in the few milliseconds after that check lets that one batch commit (harmless: restore and
  alerts are already off and re-enabling clones it again).
- A clone holds one REPEATABLE READ snapshot on the main DB while copying (delays vacuum). The
  restore's switch takes ACCESS EXCLUSIVE locks on the app tables: reads pause for its duration.
- The return point doubles the size of the replicated tables in the main DB until it is discarded or
  replaced by the next restore; there is no "undo restore" button (manual SQL possible).
- Not verified: Docker build/compose of the new service, a real SMTP e-mail, the restore's S3 check
  against a real S3 (`S3Store.list`; tests use the in-memory store), several hosts, two-phase commit
  (not used by the app).
