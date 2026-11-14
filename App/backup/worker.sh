#!/bin/sh
# PostgreSQL built-in logical replication: only committed WAL entries are copied,
# in source commit order; replication origins retain the durable apply checkpoint.
set -eu
umask 077
: "${DB_HOST:=db}" "${DB_PORT:=5432}" "${DB_NAME:=plan}" "${DB_USER:=plan}" "${DB_PASSWORD:?DB_PASSWORD required}"
: "${BACKUP_HOST:=backup-db}" "${BACKUP_PORT:=5432}" "${BACKUP_DB_NAME:=plan_backup}" "${BACKUP_DB_USER:=plan_backup}" "${BACKUP_DB_PASSWORD:?BACKUP_DB_PASSWORD required}"
: "${BACKUP_IDLE_S:=5}" "${BACKUP_MAX_DELAY_S:=300}" "${BACKUP_WAL_WARN_BYTES:=1073741824}"
: "${BACKUP_SOURCE_SSLMODE:=disable}" "${BACKUP_TARGET_SSLMODE:=disable}"

case "$BACKUP_IDLE_S:$BACKUP_MAX_DELAY_S:$BACKUP_WAL_WARN_BYTES" in *[!0-9:]*|'') echo 'Invalid backup interval or WAL limit' >&2; exit 1;; esac
[ "$BACKUP_IDLE_S" -ge 1 ] && [ "$BACKUP_MAX_DELAY_S" -ge "$BACKUP_IDLE_S" ] || exit 1
# Keep the source and target unmistakably separate and require operator confirmation.
source_id="$DB_HOST:$DB_PORT/$DB_NAME"
target_id="$BACKUP_HOST:$BACKUP_PORT/$BACKUP_DB_NAME"
[ "$source_id" != "$target_id" ] || { echo 'Source and target coincide' >&2; exit 1; }
[ "${BACKUP_CONFIRM_TARGET:-}" = "$target_id" ] || { echo "Set BACKUP_CONFIRM_TARGET=$target_id" >&2; exit 1; }
for value in "$DB_NAME" "$BACKUP_DB_NAME" "$DB_USER" "$BACKUP_DB_USER"; do
  case "$value" in ''|*[!a-zA-Z0-9_]*) echo 'Unsafe PostgreSQL name' >&2; exit 1;; esac
done
source_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$DB_NAME" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" PGSSLMODE="$BACKUP_SOURCE_SSLMODE" "$@"; }
target_pg() { PGCONNECT_TIMEOUT=5 PGHOST="$BACKUP_HOST" PGPORT="$BACKUP_PORT" PGDATABASE="$BACKUP_DB_NAME" PGUSER="$BACKUP_DB_USER" PGPASSWORD="$BACKUP_DB_PASSWORD" PGSSLMODE="$BACKUP_TARGET_SSLMODE" "$@"; }
source_sql() { source_pg psql -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
target_sql() { target_pg psql -X -q -v ON_ERROR_STOP=1 -At -c "$1"; }
log() { printf '[backup] %s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >&2; }
# PID 1 receives SIGTERM from Compose; an orderly stop is successful.
# The EXIT trap used for a temporary SQL dump remains independent.
gracious_stop() { log 'Shutdown requested, exiting normally'; exit 0; }
trap 'gracious_stop' TERM INT
# Never send free-form error messages or connection strings to admin dashboards.
set_state() {
  code=$1
  case "$code" in initializing|disabled|syncing|available|delayed|error) ;; *) exit 1;; esac
  if [ "$code" = delayed ] || [ "$code" = error ]; then
    source_sql "UPDATE public.backup_control SET state='$code',stalled_since=coalesce(stalled_since,clock_timestamp()),error_code='$code', changed_at=clock_timestamp() WHERE singleton" >/dev/null || :
  else
    source_sql "UPDATE public.backup_control SET state='$code',changed_at=clock_timestamp() WHERE singleton AND state IS DISTINCT FROM '$code'" >/dev/null || :
  fi
}
# PostgreSQL conninfo escaping: ordinary shell quoting is not sufficient.
# URLs are built with percent-encoded components to avoid credential injection.
encode_uri() { printf '%s' "$1" | od -An -tx1 | tr -d '\n ' | sed 's/../%&/g'; }
case "$BACKUP_SOURCE_SSLMODE:$BACKUP_TARGET_SSLMODE" in
  disable:disable|disable:require|require:disable|require:require|verify-full:verify-full|verify-full:disable|disable:verify-full|require:verify-full|verify-full:require|verify-ca:verify-ca|verify-ca:disable|disable:verify-ca|require:verify-ca|verify-ca:require) ;;
  *) echo 'Invalid PostgreSQL SSL mode' >&2; exit 1;;
esac
# A URI using percent encoding of all bytes is valid for PostgreSQL URI parsers.
source_url="postgresql://$(encode_uri "$DB_USER"):$(encode_uri "$DB_PASSWORD")@$DB_HOST:$DB_PORT/$(encode_uri "$DB_NAME")?sslmode=$BACKUP_SOURCE_SSLMODE"
# Host names must not contain conninfo separators.
case "$DB_HOST:$BACKUP_HOST" in *[!a-zA-Z0-9._:-]*) echo 'Unsafe database host' >&2; exit 1;; esac

# Guard against accidentally replicating between databases on the same cluster.
primary_cluster=$(source_sql 'SELECT system_identifier FROM pg_control_system()')
secondary_cluster=$(target_sql 'SELECT system_identifier FROM pg_control_system()')
[ -n "$primary_cluster" ] && [ -n "$secondary_cluster" ] && [ "$primary_cluster" != "$secondary_cluster" ] || {
  log 'Primary and backup must be independent PostgreSQL clusters'; exit 1;
}
setup_source() {
  source_pg psql -X -q -v ON_ERROR_STOP=1 -f /backup/source.sql >/dev/null
  # Explicit publication omits backup_control and migration metadata.
  tables=$(source_sql "SELECT string_agg(format('public.%I',c.relname),', ' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname NOT LIKE 'backup_%' AND c.relname NOT IN ('kysely_migration','kysely_migration_lock')")
  [ -n "$tables" ] || { log 'No application tables for publication'; return 1; }
  if [ "$(source_sql "SELECT count(*) FROM pg_publication WHERE pubname='action_plan_backup_publication'")" = 0 ]; then
    source_sql "CREATE PUBLICATION action_plan_backup_publication FOR TABLE $tables WITH (publish = 'insert, update, delete, truncate')" >/dev/null
  else
    source_sql "ALTER PUBLICATION action_plan_backup_publication SET TABLE $tables" >/dev/null
  fi
}

initialize_subscription() {
  # A previously created subscription retains its slot/checkpoint across polls and restarts.
  # Do not log 'initialising' or reset the status every time we monitor an existing slot.
  if [ "$(target_sql "SELECT count(*) FROM pg_subscription WHERE subname='action_plan_backup_subscription'")" = 1 ]; then return 0; fi
  log 'Initialising logical replication with transactional table synchronisation'
  set_state initializing
  # Schema definitions must exist before CREATE SUBSCRIPTION; data is copied
  # using the subscriber's initial-sync snapshot, not pg_dump's moving clock.
  work=$(mktemp)
  trap 'rm -f "$work"' EXIT
  source_pg pg_dump -w --schema-only --no-owner --no-privileges > "$work"
  target_pg psql -X -q -v ON_ERROR_STOP=1 -f "$work" >/dev/null
  rm -f "$work"
  trap - EXIT
  target_sql "CREATE SUBSCRIPTION action_plan_backup_subscription CONNECTION '$source_url' PUBLICATION action_plan_backup_publication WITH (copy_data=true, enabled=true, create_slot=true)" >/dev/null
  set_state syncing
}

# The logical replication origin and slot persist in PostgreSQL across crashes.
# On disable drop the subscription/slot to release WAL; on re-enable reclone.
stop_subscription() {
  if [ "$(target_sql "SELECT count(*) FROM pg_subscription WHERE subname='action_plan_backup_subscription'")" = 1 ]; then
    target_sql 'ALTER SUBSCRIPTION action_plan_backup_subscription DISABLE' >/dev/null
    target_sql 'DROP SUBSCRIPTION action_plan_backup_subscription' >/dev/null
  fi
}

# A fresh subscriber is required on re-enable; replay cannot skip the disabled period.
last_enabled=''
last_changed=0
last_apply=0
last_applied_activity=''
previous_activity=''
while :; do
  if ! setup_source; then set_state error; log 'Source setup failed'; sleep 5; continue; fi
  while :; do
    if ! enabled=$(source_sql 'SELECT enabled FROM public.backup_control WHERE singleton'); then log 'Source unavailable'; sleep 5; continue; fi
    if [ "$enabled" = f ]; then
      if [ "$last_enabled" != f ]; then
        if ! stop_subscription; then set_state error; log 'Cannot disable subscription; subscriber may still be applying'; sleep 5; continue; fi
      fi
      set_state disabled
      last_enabled=f
      sleep 2
      continue
    fi
    if [ "$last_enabled" = f ]; then
      set_state initializing
      if ! /bin/sh /backup/reclone.sh; then
        set_state error
        log 'Reclone failed; the previous backup remains readable'
        sleep 5
        continue
      fi
      last_enabled=t
      last_changed=$(date +%s)
      last_apply=$last_changed
      last_applied_activity=''
      continue
    fi
    # An administrator may disable and re-enable while this worker is down.
    # A generation > 1 with an initializing state means a new backup generation
    # was requested; an old slot must never silently replay the disabled period.
    if [ "$last_enabled" = '' ]; then
      generation=$(source_sql 'SELECT generation FROM public.backup_control WHERE singleton')
      desired_state=$(source_sql 'SELECT state FROM public.backup_control WHERE singleton')
      if [ "$generation" -gt 1 ] && [ "$desired_state" = initializing ] &&
         [ "$(target_sql "SELECT count(*) FROM pg_subscription WHERE subname='action_plan_backup_subscription'" 2>/dev/null || echo 0)" = 1 ]; then
        if ! /bin/sh /backup/reclone.sh; then set_state error; log 'Reclone required for changed generation'; sleep 5; continue; fi
      fi
    fi
    if [ "$(target_sql "SELECT count(*) FROM pg_subscription WHERE subname='action_plan_backup_subscription'" 2>/dev/null || echo 0)" = 0 ] &&
       [ "$(target_sql "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='users'" 2>/dev/null || echo 0)" != 0 ]; then
      # Existing backup without a slot cannot safely resume from an old position.
      if ! /bin/sh /backup/reclone.sh; then set_state error; log 'Reclone required after previous disable'; sleep 5; continue; fi
    fi
    if ! initialize_subscription; then set_state error; log 'Subscriber bootstrap failed'; sleep 5; continue; fi
    last_enabled=t
    slot=$(target_sql "SELECT subslotname FROM pg_subscription WHERE subname='action_plan_backup_subscription'" 2>/dev/null || echo '')
    [ -n "$slot" ] || { set_state error; sleep 2; continue; }
    # Initial synchronisation must run to completion before applying the debounce.
    ready=$(target_sql "SELECT CASE WHEN count(*)>0 AND bool_and(srsubstate='r') THEN 't' ELSE 'f' END FROM pg_subscription_rel WHERE srsubid=(SELECT oid FROM pg_subscription WHERE subname='action_plan_backup_subscription')" 2>/dev/null || echo f)
    if [ "$ready" != t ]; then
      set_state syncing
      sleep 2
      continue
    fi
    now=$(date +%s)
    # This source-wide committed transaction counter is used only as a hint to
    # extend the idle window; it is not used as a data-replication checkpoint.
    observed=$(source_sql "SELECT pg_current_wal_lsn()::text" 2>/dev/null || echo '')
    activity=$(source_sql "SELECT coalesce(max(id),0) FROM public.backup_activity" 2>/dev/null || echo '')
    [ -n "$observed" ] && [ -n "$activity" ] || { set_state error; sleep 2; continue; }
    if [ "$activity" != "$previous_activity" ]; then last_changed=$now; fi
    previous_activity=$activity
    if [ "$last_apply" -eq 0 ]; then last_apply=$now; fi
    if [ "$activity" != "$last_applied_activity" ] && { [ $((now-last_changed)) -ge "$BACKUP_IDLE_S" ] || [ $((now-last_apply)) -ge "$BACKUP_MAX_DELAY_S" ]; }; then
      target_sql 'ALTER SUBSCRIPTION action_plan_backup_subscription ENABLE' >/dev/null || { set_state error; sleep 2; continue; }
      set_state syncing
      # Wait for the durable slot to acknowledge WAL up through the observed tip.
      cursor="$observed"
      attempts=0
      while [ "$attempts" -lt 120 ]; do
        caught=$(source_sql "SELECT coalesce(pg_wal_lsn_diff(confirmed_flush_lsn, '$cursor'::pg_lsn)>=0,false) FROM pg_replication_slots WHERE slot_name='$slot'" 2>/dev/null || echo f)
        [ "$caught" = t ] && break
        attempts=$((attempts+1))
        sleep 1
      done
      if [ "$caught" = t ]; then
        # Pause only after the checkpoint has been flushed on the subscriber.
        target_sql 'ALTER SUBSCRIPTION action_plan_backup_subscription DISABLE' >/dev/null || { set_state error; sleep 2; continue; }
        last_apply=$(date +%s)
        source_sql "UPDATE public.backup_control SET state='available', last_success_at=clock_timestamp(), last_source_lsn='$cursor', last_replayed_lsn=(SELECT confirmed_flush_lsn FROM pg_replication_slots WHERE slot_name='$slot'), pending_bytes=0,stalled_since=NULL,error_code=NULL, changed_at=clock_timestamp() WHERE singleton" >/dev/null
        last_applied_activity=$activity
      else
        set_state delayed
        log 'Replication has not reached the source checkpoint'
      fi
    fi
    # Check WAL retained by the logical slot before it fills the primary disk.
    retained=$(source_sql "SELECT coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(),restart_lsn)::bigint,0) FROM pg_replication_slots WHERE slot_name='$slot'" 2>/dev/null || echo 0)
    case "$retained" in ''|*[!0-9]*) retained=0;; esac
    if [ "$retained" -gt 0 ] && [ "$retained" != "${last_reported_retained:-}" ]; then
      source_sql "UPDATE public.backup_control SET pending_bytes=$retained WHERE singleton" >/dev/null || :
      last_reported_retained=$retained
      # This metadata update is not an application change and must not force replay.
    fi
    if [ "$retained" -gt "$BACKUP_WAL_WARN_BYTES" ]; then
      set_state delayed
      log 'Logical WAL retention exceeded warning threshold; inspect replication and disk space'
    fi
    sleep 1
  done
done
