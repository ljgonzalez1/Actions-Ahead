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
# Transaction rolled back: must never appear on subscriber.
source_pg "BEGIN; INSERT INTO app_settings(key,value,updated_at) VALUES ('$key','aborted',now()::text); ROLLBACK;"
sleep 2
[ "$(target_pg "SELECT count(*) FROM app_settings WHERE key='$key'")" = 0 ] || { echo 'Replicated an aborted transaction' >&2; exit 1; }
source_pg "INSERT INTO app_settings(key,value,updated_at) VALUES ('$key','committed',now()::text);"
count=0
while [ "$count" -lt 180 ]; do
  if [ "$(target_pg "SELECT coalesce(max(value),'') FROM app_settings WHERE key='$key'")" = committed ]; then
    echo 'Committed row replicated, aborted row excluded'
    exit 0
  fi
  count=$((count+1))
  sleep 1
done
echo 'Replication timeout' >&2
exit 1
