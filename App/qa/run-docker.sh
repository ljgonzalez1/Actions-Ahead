#!/bin/sh
set -eu

if [ "${ACTION_PLAN_TEST_CONTAINER:-}" != 1 ]; then
  echo 'Run the disposable service tests in the Dockerfile test target.' >&2
  exit 2
fi

work=$(mktemp -d)
results=${QA_RESULTS_DIR:-qa-results}
mkdir -p "$results"
api_pid=
replica_pid=
web_pid=
proxy_pid=
s3_pid=
cleanup() {
  status=$?
  trap - EXIT
  if [ "$status" -ne 0 ]; then
    for log in "$work"/*.log; do
      if [ -f "$log" ]; then printf '\n%s\n' "$log"; tail -100 "$log"; fi
    done
  fi
  for pid in "$proxy_pid" "$web_pid" "$replica_pid" "$api_pid" "$s3_pid"; do
    if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || :; fi
  done
  if [ -f "$work/pg/postmaster.pid" ]; then runuser -u postgres -- pg_ctl -D "$work/pg" -m immediate -w stop || :; fi
  wait
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export TZ=UTC QA_RESULTS_DIR="$results" QA_ORIGIN=http://127.0.0.1:8080
export DB_CLIENT=postgres DB_HOST=127.0.0.1 DB_PORT=5433 DB_NAME=plan_test DB_USER=postgres DB_SSL=off
export DB_PASSWORD=qa-disposable-postgres-password PGPASSWORD=qa-disposable-postgres-password
export S3_ENDPOINT=http://127.0.0.1:7070 S3_REGION=us-east-1 S3_BUCKET=action-plan-qa
export S3_ACCESS_KEY=qa-disposable-s3-access S3_SECRET_KEY=qa-disposable-s3-secret-password S3_FORCE_PATH_STYLE=true
export ADMIN_USERNAME=qa-admin ADMIN_PASSWORD=QA-admin-disposable-4937
export INITIAL_USER_USERNAME=qa-user INITIAL_USER_PASSWORD=QA-user-disposable-4937
export INITIAL_USER_FIRST_NAMES=Quality INITIAL_USER_LAST_NAMES=Assurance INITIAL_USER_BIRTH_DATE=1990-01-01
export INITIAL_USER_PHONE=+56912345678 INITIAL_USER_EMAIL=qa-user@example.invalid
export GATEWAY_REQUIRED=true GATEWAY_SECRET=qa-disposable-gateway-secret-0123456789
export JWT_SECRET=qa-disposable-session-secret-0123456789-ABCDEFGHIJ
export HOST=127.0.0.1 ALLOWED_HOSTS=127.0.0.1,localhost PUBLIC_URL='' PUBLIC_API_URL='' DATABASE_URL=''
export CORS_ORIGINS=https://qa-frontend.example.invalid
export DATA_DIR="$work/api" GATEWAY_KEY_FILE="$work/gateway-key"
export BUILD_ID=qa

# Build disposable binaries for the browser suite. The deployment build has its own later stage.
npm run build
export NODE_ENV=production
mkdir -p "$work"/pg "$work"/pgsocket "$work"/buckets "$work"/meta "$work"/api "$work"/replica
printf '%s\n' "$DB_PASSWORD" > "$work/pg-password"
chown -R postgres:postgres "$work"
runuser -u postgres -- initdb -D "$work/pg" --locale=C.UTF-8 --encoding=UTF8 \
  --auth-local=trust --auth-host=scram-sha-256 --pwfile="$work/pg-password"
rm "$work/pg-password"
runuser -u postgres -- pg_ctl -D "$work/pg" -l "$work/postgres.log" -w -t 30 \
  -o "-h 127.0.0.1 -p $DB_PORT -k $work/pgsocket" start
createdb -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME"
postgres --version
ROOT_ACCESS_KEY="$S3_ACCESS_KEY" ROOT_SECRET_KEY="$S3_SECRET_KEY" VGW_REGION="$S3_REGION" \
  versitygw --port 127.0.0.1:7070 --health /health posix --sidecar "$work/meta" "$work/buckets" > "$work/s3.log" 2>&1 &
s3_pid=$!
node qa/wait-http.mjs "$S3_ENDPOINT/health"

node api/dist/server.mjs migrate
PORT=3001 node api/dist/server.mjs serve > "$work/api.log" 2>&1 &
api_pid=$!
PORT=3002 DATA_DIR="$work/replica" node api/dist/server.mjs serve > "$work/replica.log" 2>&1 &
replica_pid=$!
PORT=3000 node web/serve/server.mjs web/dist > "$work/web.log" 2>&1 &
web_pid=$!
node qa/proxy.mjs > "$work/proxy.log" 2>&1 &
proxy_pid=$!
node qa/wait-http.mjs "$QA_ORIGIN/api/health" "$QA_ORIGIN/healthz" "http://127.0.0.1:3002/api/health"
node qa/api.mjs
node qa/size.mjs
node --import tsx qa/scale.mjs
node qa/browser.mjs

# Stop both writers before the separate database restore tests.
kill "$api_pid" "$replica_pid"
wait "$api_pid" "$replica_pid"
api_pid=
replica_pid=
sh qa/check-backup.sh
