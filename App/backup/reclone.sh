#!/bin/sh
# Rebuild a separate candidate subscriber without destroying the last verified backup.
# Called exclusively by the backup worker when an administrator re-enables backup.
set -eu
umask 077
: "${DB_HOST:=db}" "${DB_PORT:=5432}" "${DB_NAME:=plan}" "${DB_USER:=plan}" "${DB_PASSWORD:?}"
: "${BACKUP_HOST:=backup-db}" "${BACKUP_PORT:=5432}" "${BACKUP_DB_NAME:=plan_backup}" "${BACKUP_DB_USER:=plan_backup}" "${BACKUP_DB_PASSWORD:?}"
: "${BACKUP_SOURCE_SSLMODE:=disable}" "${BACKUP_TARGET_SSLMODE:=disable}"
for name in "$BACKUP_DB_NAME" "$BACKUP_DB_USER"; do case "$name" in ''|*[!a-zA-Z0-9_]*) echo 'Invalid SQL identifier' >&2; exit 1;; esac; done
[ "${BACKUP_CONFIRM_TARGET:-}" = "$BACKUP_HOST:$BACKUP_PORT/$BACKUP_DB_NAME" ] || exit 1
candidate="${BACKUP_DB_NAME}_candidate"
previous="${BACKUP_DB_NAME}_previous"
source_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$DB_NAME" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" "$@"; }
target_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$candidate" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" "$@"; }
maint_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE=postgres PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" "$@"; }
# Existing previous generation is an operator's point of return: never overwrite it.
exists=$(maint_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_database WHERE datname IN ('$candidate','$previous')")
[ "$exists" = 0 ] || { echo 'Candidate or previous backup database exists; inspect it first' >&2; exit 1; }
maint_pg createdb "$candidate"
work=$(mktemp)
trap 'rm -f "$work"' EXIT HUP INT TERM
source_pg pg_dump --schema-only --no-owner --no-privileges --file="$work"
target_pg psql -Xq -v ON_ERROR_STOP=1 -f "$work" >/dev/null
rm -f "$work"
trap - EXIT HUP INT TERM
# The source is already publishing committed changes, including the initial copy's WAL.
# The candidate's separate slot leaves the previous database intact until promotion.
# percent encoding is required for credentials embedded in a libpq URI.
encode_uri() { printf %s "$1" | od -An -tx1 | tr -d '\n ' | sed 's/../%&/g'; }
case "$DB_HOST" in ''|*[!a-zA-Z0-9._:-]*) exit 1;; esac
url="postgresql://$(encode_uri "$DB_USER"):$(encode_uri "$DB_PASSWORD")@$DB_HOST:$DB_PORT/$(encode_uri "$DB_NAME")?sslmode=$BACKUP_SOURCE_SSLMODE"
target_pg psql -Xq -v ON_ERROR_STOP=1 -c "CREATE SUBSCRIPTION action_plan_backup_candidate CONNECTION '$url' PUBLICATION action_plan_backup_publication WITH (copy_data=true, enabled=true, create_slot=true)" >/dev/null
attempt=0
while [ "$attempt" -lt 300 ]; do
  ready=$(target_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT CASE WHEN count(*)>0 AND bool_and(srsubstate='r') THEN 't' ELSE 'f' END FROM pg_subscription_rel WHERE srsubid=(SELECT oid FROM pg_subscription WHERE subname='action_plan_backup_candidate')")
  [ "$ready" = t ] && break
  sleep 2
  attempt=$((attempt+1))
done
[ "$ready" = t ] || { echo 'Candidate initial copy did not finish; old backup unchanged' >&2; exit 1; }
# Verify all tables were copied and the candidate has reached a durable WAL checkpoint.
head=$(source_pg psql -XqAt -v ON_ERROR_STOP=1 -c 'SELECT pg_current_wal_lsn()')
attempt=0
while [ "$attempt" -lt 120 ]; do
  current=$(source_pg psql -XqAt -v ON_ERROR_STOP=1 -c "SELECT coalesce(pg_wal_lsn_diff(confirmed_flush_lsn,'$head'::pg_lsn)>=0,false) FROM pg_replication_slots WHERE slot_name='action_plan_backup_candidate'")
  [ "$current" = t ] && break
  sleep 1
  attempt=$((attempt+1))
done
[ "$current" = t ] || { echo 'Candidate did not reach the required WAL position' >&2; exit 1; }
target_pg psql -Xq -v ON_ERROR_STOP=1 -c 'ALTER SUBSCRIPTION action_plan_backup_candidate DISABLE' >/dev/null
# All commands close their connections before renaming. On a failure restore old name.
maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$BACKUP_DB_NAME\" RENAME TO \"$previous\"" || exit 1
if ! maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$candidate\" RENAME TO \"$BACKUP_DB_NAME\""; then
  maint_pg psql -Xq -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$previous\" RENAME TO \"$BACKUP_DB_NAME\"" || :
  exit 1
fi
# Candidate is now the active backup. Keep previous DB but remove its WAL slot.
PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$previous" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" psql -Xq -v ON_ERROR_STOP=1 -c 'DROP SUBSCRIPTION IF EXISTS action_plan_backup_subscription' >/dev/null
PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$BACKUP_DB_NAME" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" psql -Xq -v ON_ERROR_STOP=1 -c 'ALTER SUBSCRIPTION action_plan_backup_candidate RENAME TO action_plan_backup_subscription' >/dev/null
# Keep the previous database until explicitly inspected and removed by the operator.
source_pg psql -Xq -v ON_ERROR_STOP=1 -c "UPDATE public.backup_control SET generation=generation+1,state='available',stalled_since=NULL,error_code=NULL,last_success_at=clock_timestamp() WHERE singleton" >/dev/null
printf '%s\n' 'Reclone promoted; prior backup database retained for manual recovery'
