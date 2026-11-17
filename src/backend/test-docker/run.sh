#!/bin/sh
# ─────────────────────────────────────────────────────────────────────────────
#  npm run test:docker (REQ_TEST_ENVIRONMENT, REQ_TEST_CI): integration tests against a REAL
#  PostgreSQL (main and backup, two separate servers) and the REAL S3-compatible storage
#  (versitygw), started here for the duration of the run, inside the «test» stage of
#  src/backend/Dockerfile (no host Docker socket, no production resources).
#
#   1. two throw-away PostgreSQL clusters (initdb) on 127.0.0.1:55432 (main) and :55433 (backup)
#   2. versitygw (POSIX backend) on 127.0.0.1:17070 with throw-away folders and keys
#   3. waits for their health, then runs vitest with test-docker/vitest.config.ts
#   4. stops everything and deletes the folders on exit (also on failure or Ctrl-C)
#
#  Already running services can be given instead (nothing is started then):
#    TEST_PG_URL, TEST_PG_BACKUP_URL, TEST_S3_ENDPOINT (+ TEST_S3_ACCESS_KEY, TEST_S3_SECRET_KEY)
#  Requirements when started here: initdb, pg_ctl, pg_isready (PostgreSQL 18) and versitygw on PATH.
# ─────────────────────────────────────────────────────────────────────────────
set -eu

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ap-test-docker.XXXXXX")"
PG_USER="${TEST_PG_SUPERUSER:-postgres}"
STARTED_PG=""
S3_PID=""

log() { echo "[test:docker] $*"; }

as_pg() {
  # PostgreSQL refuses to run as root: inside the image the «postgres» user runs it
  if [ "$(id -u)" = "0" ]; then su-exec postgres "$@"; else "$@"; fi
}

cleanup() {
  status=$?
  set +e
  for dir in $STARTED_PG; do as_pg pg_ctl -D "$dir" -m fast -w stop >/dev/null 2>&1; done
  [ -n "$S3_PID" ] && kill "$S3_PID" 2>/dev/null && wait "$S3_PID" 2>/dev/null
  rm -rf "$WORK"
  log "services stopped, temporary folders removed (exit $status)"
  exit $status
}
trap cleanup EXIT INT TERM

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "[test:docker] $1 is missing: run this inside the test stage (docker build --target test -f backend/Dockerfile src) or give TEST_PG_URL, TEST_PG_BACKUP_URL and TEST_S3_ENDPOINT" >&2; exit 2; }
}

start_pg() {
  # $1 name, $2 port
  dir="$WORK/pg-$1"
  mkdir -p "$dir"
  [ "$(id -u)" = "0" ] && chown postgres:postgres "$dir" "$WORK"
  as_pg initdb -D "$dir" -U "$PG_USER" -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
  # Logical decoding is available for the backup process (wal_level=logical, as the deployment's PostgreSQL)
  as_pg pg_ctl -D "$dir" -w -t 60 -l "$WORK/pg-$1.log" -o "-c listen_addresses=127.0.0.1 -c port=$2 -c unix_socket_directories=$WORK -c wal_level=logical -c max_replication_slots=8 -c max_wal_senders=8 -c fsync=off -c timezone=UTC" start >/dev/null
  STARTED_PG="$STARTED_PG $dir"
  i=0
  until pg_isready -h 127.0.0.1 -p "$2" -q; do
    i=$((i + 1)); [ $i -gt 60 ] && { cat "$WORK/pg-$1.log" >&2; echo "[test:docker] PostgreSQL $1 did not start" >&2; exit 1; }
    sleep 0.5
  done
  psql -h 127.0.0.1 -p "$2" -U "$PG_USER" -d postgres -q -v ON_ERROR_STOP=1 -c "create role plan_test login password 'plan-test-password'" -c "create database plan_test owner plan_test" >/dev/null
  log "PostgreSQL $1 ready on 127.0.0.1:$2"
}

if [ -z "${TEST_PG_URL:-}" ]; then
  need initdb; need pg_ctl; need pg_isready; need psql
  start_pg main 55432
  start_pg backup 55433
  export TEST_PG_URL="postgres://plan_test:plan-test-password@127.0.0.1:55432/plan_test"
  export TEST_PG_BACKUP_URL="postgres://plan_test:plan-test-password@127.0.0.1:55433/plan_test"
fi

if [ -z "${TEST_S3_ENDPOINT:-}" ]; then
  need versitygw
  mkdir -p "$WORK/s3/buckets" "$WORK/s3/meta"
  export TEST_S3_ACCESS_KEY="test-access-key"
  export TEST_S3_SECRET_KEY="test-secret-key-0123456789"
  ROOT_ACCESS_KEY="$TEST_S3_ACCESS_KEY" ROOT_SECRET_KEY="$TEST_S3_SECRET_KEY" VGW_QUIET=true versitygw --port 127.0.0.1:17070 --health /health posix --sidecar "$WORK/s3/meta" "$WORK/s3/buckets" >"$WORK/s3.log" 2>&1 &
  S3_PID=$!
  i=0
  until wget -qO- http://127.0.0.1:17070/health >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -gt 60 ] && { cat "$WORK/s3.log" >&2; echo "[test:docker] versitygw did not start" >&2; exit 1; }
    sleep 0.5
  done
  export TEST_S3_ENDPOINT="http://127.0.0.1:17070"
  log "versitygw ready on 127.0.0.1:17070"
fi
export TEST_S3_BUCKET="${TEST_S3_BUCKET:-action-plan-test}"

cd "$HERE/.."
log "running the integration tests (real PostgreSQL and S3)"
npx vitest run --config test-docker/vitest.config.ts "$@"
