#!/bin/sh
set -eu
umask 077

: "${DB_HOST:=db}" "${DB_PORT:=5432}" "${DB_NAME:=plan}" "${DB_USER:=plan}" "${DB_PASSWORD:?Set DB_PASSWORD for the snapshot source}"
: "${BACKUP_HOST:=backup-db}" "${BACKUP_PORT:=5432}" "${BACKUP_DB_NAME:=plan_backup}" "${BACKUP_DB_USER:=plan_backup}"
: "${BACKUP_DB_PASSWORD:?Set BACKUP_DB_PASSWORD for the snapshot target}"
: "${BACKUP_INTERVAL_S:=300}" "${BACKUP_SOURCE_SSLMODE:=disable}" "${BACKUP_TARGET_SSLMODE:=disable}"

if [ "${BACKUP_CONFIRM_TARGET:-}" != "$BACKUP_HOST:$BACKUP_PORT/$BACKUP_DB_NAME" ]; then
  printf '%s\n' 'Confirm the dedicated destination using BACKUP_CONFIRM_TARGET=host:port/database.' >&2
  exit 1
fi
if [ "$DB_HOST:$DB_PORT/$DB_NAME" = "$BACKUP_CONFIRM_TARGET" ]; then
  printf '%s\n' 'The backup destination must differ from the source.' >&2
  exit 1
fi
case "$BACKUP_INTERVAL_S" in ''|*[!0-9]*) exit 1;; esac
[ "$BACKUP_INTERVAL_S" -ge 30 ] || exit 1

source_pg() {
  PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$DB_NAME" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" "$@"
}
target_pg() {
  PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$BACKUP_DB_NAME" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" "$@"
}

working=$(mktemp -d)
trap 'rm -rf "$working"' EXIT
trap 'exit 0' INT TERM
while :; do
  if source_id=$(source_pg psql -XAtwqc 'select system_identifier from pg_control_system()') &&
     target_id=$(target_pg psql -XAtwqc 'select system_identifier from pg_control_system()') &&
     [ -n "$source_id" ] && [ -n "$target_id" ] && [ "$source_id" != "$target_id" ] &&
     source_pg pg_dump -w --format=custom --no-owner --no-privileges --file="$working/source.dump" &&
     target_pg pg_restore --single-transaction --exit-on-error --clean --if-exists --no-owner --no-privileges --dbname="$BACKUP_DB_NAME" "$working/source.dump"; then
    date -u '+Snapshot committed at %Y-%m-%dT%H:%M:%SZ'
  else
    printf '%s\n' 'Snapshot failed. The previous committed backup is preserved.' >&2
  fi
  rm -f "$working/source.dump"
  sleep "$BACKUP_INTERVAL_S" &
  wait "$!"
done
