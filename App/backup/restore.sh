#!/bin/sh
# Operator-controlled restore. Both API and backup worker MUST be stopped.
# Candidate and previous source databases are kept for recovery; no destructive
# replacement of a live database or re-use of offline synchronization tokens.
set -eu
umask 077
: "${DB_HOST:=db}" "${DB_PORT:=5432}" "${DB_NAME:=plan}" "${DB_USER:=plan}" "${DB_PASSWORD:?}"
: "${BACKUP_HOST:=backup-db}" "${BACKUP_PORT:=5432}" "${BACKUP_DB_NAME:=plan_backup}" "${BACKUP_DB_USER:=plan_backup}" "${BACKUP_DB_PASSWORD:?}"
: "${BACKUP_SOURCE_SSLMODE:=disable}" "${BACKUP_TARGET_SSLMODE:=disable}"
[ "${BACKUP_RESTORE_CONFIRM:-}" = "restore:$DB_NAME:from:$BACKUP_DB_NAME" ] || { echo 'Explicit BACKUP_RESTORE_CONFIRM required' >&2; exit 1; }
[ "${BACKUP_RESTORE_S3_VERIFIED:-}" = yes ] || { echo 'Verify all required S3 objects and set BACKUP_RESTORE_S3_VERIFIED=yes' >&2; exit 1; }
[ "$DB_HOST:$DB_PORT/$DB_NAME" != "$BACKUP_HOST:$BACKUP_PORT/$BACKUP_DB_NAME" ] || exit 1
for name in "$DB_NAME" "$BACKUP_DB_NAME" "$DB_USER" "$BACKUP_DB_USER"; do case "$name" in ''|*[!a-zA-Z0-9_]*) exit 1;; esac; done
candidate="${DB_NAME}_restore_candidate"
previous="${DB_NAME}_pre_restore"
source_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$DB_NAME" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" "$@"; }
backup_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$BACKUP_DB_NAME" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" "$@"; }
maint_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE=postgres PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" "$@"; }
# Fail before touching data if database, worker or network topology is unexpected.
source_id=$(source_pg psql -XqAt -v ON_ERROR_STOP=1 -c 'SELECT system_identifier FROM pg_control_system()')
backup_id=$(backup_pg psql -XqAt -v ON_ERROR_STOP=1 -c 'SELECT system_identifier FROM pg_control_system()')
[ -n "$source_id" ] && [ -n "$backup_id" ] && [ "$source_id" != "$backup_id" ] || { echo 'Separate PostgreSQL clusters required' >&2; exit 1; }
state=$(source_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT state FROM backup_control WHERE singleton")
[ "$state" = available ] || { echo 'Backup is not in a verified available state' >&2; exit 1; }
checkpoint=$(source_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT last_replayed_lsn::text FROM backup_control WHERE singleton")
last_at=$(source_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT last_success_at::text FROM backup_control WHERE singleton")
[ -n "$checkpoint" ] && [ "${BACKUP_RESTORE_EXPECT_LSN:-}" = "$checkpoint" ] || {
  printf 'Backup checkpoint: %s (%s). Set BACKUP_RESTORE_EXPECT_LSN to this exact value after reviewing it.\n' "$checkpoint" "$last_at" >&2
  exit 1
}
printf 'Restoring verified backup checkpoint %s (%s). Later changes will be lost.\n' "$checkpoint" "$last_at" >&2
connections=$(maint_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_stat_activity WHERE datname='$DB_NAME'")
[ "$connections" = 0 ] || { echo 'Stop all API and backup workers before restore; active connections detected' >&2; exit 1; }
exists=$(maint_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_database WHERE datname IN ('$candidate','$previous')")
[ "$exists" = 0 ] || { echo 'Previous or candidate DB exists: preserve it and investigate' >&2; exit 1; }
# Refuse a backup whose table copy has not completed or whose subscriber is active.
ready=$(backup_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT CASE WHEN count(*) > 0 AND bool_and(srsubstate='r') THEN 't' ELSE 'f' END FROM pg_subscription_rel WHERE srsubid=(SELECT oid FROM pg_subscription WHERE subname='action_plan_backup_subscription')")
subenabled=$(backup_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT subenabled FROM pg_subscription WHERE subname='action_plan_backup_subscription'")
[ "$ready" = t ] && [ "$subenabled" = f ] || { echo 'Subscriber must be complete and paused' >&2; exit 1; }
maint_pg createdb "$candidate"
work=$(mktemp)
trap 'rm -f "$work"' EXIT HUP INT TERM
backup_pg pg_dump --format=custom --no-owner --no-privileges --no-subscriptions --no-publications --file="$work"
PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$candidate" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$candidate" "$work"
rm -f "$work"
trap - EXIT HUP INT TERM
# Validate the candidate and invalidate sessions and offline anchors from the old generation.
epoch=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$candidate" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" psql -X -q -v ON_ERROR_STOP=1 -v epoch="$epoch" <<'SQL'
BEGIN;
SELECT 1 FROM users LIMIT 1;
SELECT 1 FROM plans LIMIT 1;
UPDATE users SET token_version=token_version+1;
INSERT INTO app_settings(key,value,updated_at) VALUES('offline_epoch', :'epoch', to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at;
INSERT INTO backup_control(singleton,enabled,generation,state,changed_at)
  VALUES (true,false,2,'disabled',clock_timestamp())
  ON CONFLICT (singleton) DO UPDATE SET enabled=false,state='disabled',generation=backup_control.generation+1,changed_at=clock_timestamp();
-- Explicit identity values copied by logical replication do not advance sequences.
DO $$ DECLARE r record; maximum bigint; BEGIN
  FOR r IN SELECT pg_get_serial_sequence(format('%I.%I',table_schema,table_name),column_name) AS seq,
                  format('%I.%I',table_schema,table_name) AS tbl, column_name AS col
           FROM information_schema.columns WHERE table_schema='public'
  LOOP
    IF r.seq IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT max(%I) FROM %s',r.col,r.tbl) INTO maximum;
    IF maximum IS NOT NULL THEN PERFORM setval(r.seq,maximum,true); END IF;
  END LOOP;
END $$;
COMMIT;
SQL
# Final source swap: refuse new primary connections between the check and rename.
maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DB_NAME\" WITH ALLOW_CONNECTIONS false"
connections=$(maint_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_stat_activity WHERE datname='$DB_NAME'")
if [ "$connections" != 0 ]; then
  maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DB_NAME\" WITH ALLOW_CONNECTIONS true" || :
  echo 'A new database connection arrived before the restore barrier' >&2
  exit 1
fi
# Do not reopen old DB after a successful swap; it remains a rollback point.
if ! maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DB_NAME\" RENAME TO \"$previous\""; then
  maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DB_NAME\" WITH ALLOW_CONNECTIONS true" || :
  echo 'Restore aborted before primary database rename; old primary reopened' >&2
  exit 1
fi
if ! maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$candidate\" RENAME TO \"$DB_NAME\""; then
  maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$previous\" RENAME TO \"$DB_NAME\"" || :
  maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$DB_NAME\" WITH ALLOW_CONNECTIONS true" || :
  exit 1
fi
printf '%s\n' 'Restore swapped. Old primary retained as rollback. Backup disabled; reclone before reactivation.'
