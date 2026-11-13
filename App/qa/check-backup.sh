#!/bin/sh
# Invoked after the disposable API replicas have stopped. The primary PostgreSQL and S3 stay up.
set -eu

case "${DB_HOST:-}:${DB_NAME:-}:${DB_USER:-}:${NODE_ENV:-}" in
  127.0.0.1:plan_test:postgres:production) ;;
  *) echo 'The backup test requires the disposable QA primary.' >&2; exit 2 ;;
esac

work=$(mktemp -d)
worker=
first_commit=
cleanup() {
  status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    for file in "$work"/*.log; do [ ! -f "$file" ] || tail -80 "$file" >&2; done
  fi
  for process in "$first_commit" "$worker"; do
    if [ -n "$process" ]; then kill "$process" 2>/dev/null || :; wait "$process" 2>/dev/null || :; fi
  done
  if [ -f "$work/pg/postmaster.pid" ]; then runuser -u postgres -- pg_ctl -D "$work/pg" -m immediate -w stop; fi
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export BACKUP_HOST=127.0.0.1 BACKUP_PORT=5434 BACKUP_DB_NAME=plan_backup_qa BACKUP_DB_USER=postgres
export BACKUP_DB_PASSWORD=qa-disposable-backup-password BACKUP_CONFIRM_TARGET=127.0.0.1:5434/plan_backup_qa
export BACKUP_IDLE_S=5 BACKUP_SOURCE_SSLMODE=disable BACKUP_TARGET_SSLMODE=disable
mkdir -p "$work/pg" "$work/socket" "$work/return"
printf '%s\n' "$BACKUP_DB_PASSWORD" > "$work/password"
chown -R postgres:postgres "$work"
runuser -u postgres -- initdb -D "$work/pg" --locale=C.UTF-8 --encoding=UTF8 \
  --auth-local=trust --auth-host=scram-sha-256 --pwfile="$work/password" > "$work/init.log"
rm "$work/password"
runuser -u postgres -- pg_ctl -D "$work/pg" -l "$work/postgres.log" -w -t 30 \
  -o "-h $BACKUP_HOST -p $BACKUP_PORT -k $work/socket" start
PGPASSWORD=$BACKUP_DB_PASSWORD createdb -h "$BACKUP_HOST" -p "$BACKUP_PORT" -U "$BACKUP_DB_USER" "$BACKUP_DB_NAME"

primary() { PGPASSWORD=$DB_PASSWORD psql -X -w -v ON_ERROR_STOP=1 -Atq -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" "$@"; }
replica() { PGPASSWORD=$BACKUP_DB_PASSWORD psql -X -w -v ON_ERROR_STOP=1 -Atq -h "$BACKUP_HOST" -p "$BACKUP_PORT" -U "$BACKUP_DB_USER" -d "$BACKUP_DB_NAME" "$@"; }
restore() { node api/dist/server.mjs backup:restore "$@"; }
start_worker() {
  node api/dist/server.mjs backup:run >> "$work/worker.log" 2>&1 &
  worker=$!
}
stop_worker() { kill "$worker"; wait "$worker"; worker=; }
await_true() {
  description=$1
  shift
  for attempt in $(seq 1 45); do
    if [ "$("$@" 2>/dev/null || :)" = t ]; then return; fi
    sleep 1
  done
  printf 'Timed out waiting for %s\n' "$description" >&2
  exit 1
}

# The preview schema is part of a migrated instance; the cached rows are disposable.
primary -c "insert into public.upload_preview_pages(user_id, preview_id, page_offset, digest, payload, expires_at)
  select id, repeat('a',64), 0, repeat('b',64), '[]', '2099-01-01T00:00:00.000Z' from public.users where role='user' limit 1"
test "$(primary -c "select count(*) from public.upload_preview_pages where preview_id=repeat('a',64)")" = 1
start_worker
await_true 'initial verified copy' primary -c 'select last_success is not null from plan_backup.status'
test "$(replica -c 'select count(*) > 0 from public.attachments')" = t
test "$(replica -c 'select count(*) from public.upload_preview_pages')" = 0

# A starts first but commits after B. The journal must order them by completion.
PGAPPNAME=qa-backup-first primary <<'SQL' > "$work/first.log" 2>&1 &
begin;
insert into app_settings values ('qa_backup_first','A','2026-01-01T00:00:00.000Z');
select pg_sleep(3);
commit;
SQL
first_commit=$!
await_true 'first transaction in flight' primary -c "select exists(select 1 from pg_stat_activity where application_name='qa-backup-first' and wait_event='PgSleep')"
primary -c "insert into app_settings values ('qa_backup_second','B','2026-01-01T00:00:00.000Z')"
primary -c "begin; insert into app_settings values ('qa_backup_rollback','R','2026-01-01T00:00:00.000Z'); rollback"
wait "$first_commit"
first_commit=
test "$(primary -c "select min(b.seq) filter (where e.new_row->>'key'='qa_backup_second') < min(b.seq) filter (where e.new_row->>'key'='qa_backup_first') from plan_backup.batches b join plan_backup.events e using(tx)")" = t
test "$(primary -c "select count(*)=0 from plan_backup.events where new_row->>'key'='qa_backup_rollback'")" = t
sleep 3
test "$(replica -c "select count(*)=0 from app_settings where key in ('qa_backup_first','qa_backup_second')")" = t
await_true 'copy after the quiet interval' replica -c "select count(*)=2 from app_settings where key in ('qa_backup_first','qa_backup_second')"
test "$(replica -c "select count(*)=0 from app_settings where key='qa_backup_rollback'")" = t

# A changed target schema blocks the batch and preserves its checkpoint through restart.
checkpoint=$(replica -c 'select seq from plan_backup.checkpoint')
replica -c 'alter table public.upload_preview_pages add column qa_incompatible text'
primary -c "insert into app_settings values ('qa_backup_restart','restart','2026-01-01T00:00:00.000Z')"
await_true 'schema incompatibility' primary -c 'select failure is not null from plan_backup.status'
test "$(replica -c 'select seq from plan_backup.checkpoint')" = "$checkpoint"
kill -KILL "$worker"
wait "$worker" 2>/dev/null || :
worker=
replica -c 'alter table public.upload_preview_pages drop column qa_incompatible'
start_worker
await_true 'resume after worker restart' replica -c "select count(*)=1 from app_settings where key='qa_backup_restart'"
await_true 'verified copy after recovery' primary -c 'select failure is null and not exists(select 1 from plan_backup.batches b where b.seq > s.checkpoint) from plan_backup.status s'
stop_worker

primary -c "insert into app_settings values ('qa_backup_after','after checkpoint','2026-01-01T00:00:00.000Z')"
# Only the newer primary references a missing S3 object. The verified copy still references the real object.
attachment=$(primary -c 'select uid from public.attachments order by uid limit 1')
original_object=$(primary -c "select object_key from public.attachments where uid='$attachment'")
missing_object="$original_object.qa-missing"
primary -v object="$missing_object" -v uid="$attachment" <<'SQL'
update public.attachments set object_key=:'object' where uid=:'uid';
SQL
old_epoch=$(primary -c 'select max(epoch) from plans')
old_revision=$(primary -c 'select max(rev) from plans')
old_head=$(primary -c 'select max(seq) from plans')
restore prepare > "$work/prepare.log"
confirmation=$(node -pe 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).confirmation' < "$work/prepare.log")
test "$(primary -c 'select maintenance from plan_backup.control')" = t
if primary -c "delete from app_settings where key='qa_backup_after'" >/dev/null 2>&1; then
  echo 'The primary accepted a write during maintenance.' >&2
  exit 1
fi
if restore apply 00000000-0000-0000-0000-000000000000 "$work/return" > "$work/wrong-confirmation.log" 2>&1; then
  echo 'The restore accepted the wrong confirmation.' >&2
  exit 1
fi
if S3_ENDPOINT=http://127.0.0.1:1 S3_TIMEOUT_S=5 restore apply "$confirmation" "$work/return" > "$work/missing-storage.log" 2>&1; then
  echo 'The restore accepted unavailable S3 references.' >&2
  exit 1
fi
test "$(primary -c "select count(*)=1 from app_settings where key='qa_backup_after'")" = t
restore apply "$confirmation" "$work/return" > "$work/apply.log"
test "$(primary -c "select count(*)=0 from app_settings where key='qa_backup_after'")" = t
test "$(primary -c "select object_key from public.attachments where uid='$attachment'")" = "$original_object"
test "$(primary -c 'select count(*) from public.upload_preview_pages')" = 0
test "$(primary -v object="$missing_object" <<'SQL'
select count(*) from plan_backup.return_objects where key=:'object';
SQL
)" = 1
test "$(primary -c "select min(epoch) > $old_epoch and min(rev) > $old_revision and min(seq) > $old_head from plans")" = t
test "$(primary -c 'select maintenance from plan_backup.control')" = t
test "$(primary -c 'select applied_at is not null from plan_backup.restore')" = t
test "$(primary -c 'select count(*) > 0 from plan_backup.return_objects')" = t
node - "$work/return" <<'JS'
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const directory = process.argv[2];
const [entry] = readdirSync(directory);
const manifest = JSON.parse(readFileSync(join(directory, entry, 'manifest.json'), 'utf8'));
if (createHash('sha256').update(readFileSync(join(directory, entry, manifest.dump))).digest('hex') !== manifest.sha256) throw Error('Return point digest mismatch');
JS
restore resume "$confirmation"
test "$(primary -c 'select not maintenance from plan_backup.control')" = t
start_worker
await_true 'new generation recloned' primary -c 'select s.generation=c.generation and s.failure is null from plan_backup.control c cross join plan_backup.status s'
stop_worker
printf '%s\n' 'Backup verification passed on separate PostgreSQL clusters with live S3 references.'
