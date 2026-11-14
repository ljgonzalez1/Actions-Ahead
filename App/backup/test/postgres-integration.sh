#!/bin/sh
# Optional real-PG integration; use only an expendable source/subscriber pair.
set -eu
: "${DB_HOST:?}" "${DB_PORT:=5432}" "${DB_NAME:?}" "${DB_USER:?}" "${DB_PASSWORD:?}"
: "${BACKUP_HOST:?}" "${BACKUP_PORT:=5432}" "${BACKUP_DB_NAME:?}" "${BACKUP_DB_USER:?}" "${BACKUP_DB_PASSWORD:?}"
: "${BACKUP_SOURCE_SSLMODE:=disable}" "${BACKUP_TARGET_SSLMODE:=disable}"
[ "${BACKUP_TEST_DISPOSABLE:-}" = yes ] || { echo 'Set BACKUP_TEST_DISPOSABLE=yes only for disposable test databases' >&2; exit 1; }
source_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$DB_NAME" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" psql -XqAt -v ON_ERROR_STOP=1 -c "$1"; }
target_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$BACKUP_DB_NAME" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" psql -XqAt -v ON_ERROR_STOP=1 -c "$1"; }
key="backup_integration_$(date +%s)_$$"
activity_before=$(source_pg "SELECT count(*) FROM public.backup_activity")
# Transaction rolled back: must never appear on subscriber.
source_pg "BEGIN; INSERT INTO app_settings(key,value,updated_at) VALUES ('$key','aborted',now()::text); ROLLBACK;"
sleep 2
activity_after_rollback=$(source_pg "SELECT count(*) FROM public.backup_activity")
[ "$activity_after_rollback" = "$activity_before" ] || { echo 'An aborted transaction created a durable backup activity entry' >&2; exit 1; }
[ "$(target_pg "SELECT count(*) FROM app_settings WHERE key='$key'")" = 0 ] || { echo 'Replicated an aborted transaction' >&2; exit 1; }
source_pg "INSERT INTO app_settings(key,value,updated_at) VALUES ('$key','committed',now()::text);"
activity_after_commit=$(source_pg "SELECT count(*) FROM public.backup_activity")
[ "$activity_after_commit" -gt "$activity_before" ] || { echo 'Committed transaction did not create a backup activity entry' >&2; exit 1; }
wait_for_value() {
  key=$1
  value=$2
  count=0
  while [ "$count" -lt 180 ]; do
    actual=$(target_pg "SELECT coalesce(max(value),'') FROM app_settings WHERE key='$key'")
    if [ "$actual" = "$value" ]; then return 0; fi
    count=$((count+1))
    sleep 1
  done
  echo "Replication timeout for $key" >&2
  return 1
}
wait_for_value "$key" committed
printf '%s\n' 'PASS: rollback excluded, committed insert replicated'

# Start a transaction that commits AFTER a second, independently started one.
# Distinct rows avoid turning the test into a row-lock-ordering test.
slow="${key}_late"
fast="${key}_early"
(
  source_pg "BEGIN; INSERT INTO app_settings(key,value,updated_at) VALUES ('$slow','late',clock_timestamp()::text); SELECT pg_sleep(4); COMMIT;"
) &
slow_pid=$!
sleep 1
source_pg "INSERT INTO app_settings(key,value,updated_at) VALUES ('$fast','early',clock_timestamp()::text)"
# The slow transaction is not committed yet. It must not be visible on the subscriber.
[ "$(target_pg "SELECT count(*) FROM app_settings WHERE key='$slow'")" = 0 ] || { echo 'Replicated uncommitted slow transaction' >&2; wait "$slow_pid" || :; exit 1; }
wait "$slow_pid"
wait_for_value "$fast" early
wait_for_value "$slow" late
printf '%s\n' 'PASS: two differently ordered commits both materialized (commit order test)'

# Durable subscription checkpoint and backup_control must reflect a completed
# apply, not just the existence of rows on the subscriber.
count=0
while [ "$count" -lt 180 ]; do
  state=$(source_pg "SELECT state FROM public.backup_control WHERE singleton")
  copied=$(target_pg "SELECT count(*) FROM app_settings WHERE key IN ('$slow','$fast','$key')")
  if [ "$state" = available ] && [ "$copied" = 3 ]; then
    primary_lsn=$(source_pg "SELECT last_source_lsn::text FROM public.backup_control WHERE singleton")
    replayed_lsn=$(source_pg "SELECT last_replayed_lsn::text FROM public.backup_control WHERE singleton")
    if [ -n "$primary_lsn" ] && [ -n "$replayed_lsn" ]; then
      caught=$(source_pg "SELECT coalesce(pg_wal_lsn_diff('$replayed_lsn'::pg_lsn,'$primary_lsn'::pg_lsn)>=0,false)")
      if [ "$caught" = t ]; then echo 'PASS: backup checkpoint reflects a verified durable apply'; exit 0; fi
    fi
  fi
  count=$((count+1))
  sleep 1
done
echo 'Backup did not publish a confirmed durable checkpoint' >&2
exit 1
