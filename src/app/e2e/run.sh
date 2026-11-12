#!/bin/sh
# ─────────────────────────────────────────────────────────────────────────────
#  npm run test:e2e (AP2_TEST_E2E): browser tests of the FINAL images.
#   1. builds the images of compose.yml (their Dockerfiles run the unit and integration suites:
#      a failing test stops here) and the Playwright image (src/app/e2e/Dockerfile)
#   2. starts a throw-away stack, project «ape2e», with e2e.env and a temporary S3 folder
#   3. runs Chromium, Firefox and WebKit inside the network of its gateway (http://localhost:8080:
#      a secure context, so the service worker and the offline cache work)
#   4. keeps the report in src/app/e2e/out/ (HTML report, traces of failures) and removes the
#      throw-away stack: its containers, and the two volumes of THAT project only
#  E2E_NO_BUILD=1 reuses images already built.  E2E_KEEP=1 leaves the stack running.
#  Needs Docker (with Compose). Uses about 2.5 GB for the Playwright image.
# ─────────────────────────────────────────────────────────────────────────────
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
PROJECT="ape2e"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ap-e2e.XXXXXX")"
OUT="$HERE/out"
mkdir -p "$WORK/s3" "$OUT"
cat > "$WORK/override.yml" <<YAML
services:
  migrate:
    env_file: ["$HERE/e2e.env"]
  backend:
    env_file: ["$HERE/e2e.env"]
  s3:
    volumes:
      - "$WORK/s3:/data"
YAML
compose() { docker compose -p "$PROJECT" --env-file "$HERE/e2e.env" -f "$ROOT/compose.yml" -f "$WORK/override.yml" "$@"; }

cleanup() {
  status=$?
  set +e
  if [ "${E2E_KEEP:-}" != "1" ]; then
    compose down --remove-orphans >/dev/null 2>&1
    # Only the volumes of the throw-away project (never those of an installation)
    for v in pgdata pgbackup gateway-key plan-secrets; do docker volume rm "${PROJECT}_${v}" >/dev/null 2>&1; done
    rm -rf "$WORK"
  fi
  echo "[test:e2e] done (exit $status); report: $OUT/report/index.html"
  exit $status
}
trap cleanup EXIT INT TERM

if [ "${E2E_NO_BUILD:-}" != "1" ]; then
  echo "[test:e2e] building the images (with their tests)"
  compose build
fi
docker build -q -f "$ROOT/src/app/e2e/Dockerfile" -t action-plan-e2e:0.8.1 "$ROOT/src" >/dev/null
echo "[test:e2e] starting the throw-away stack «${PROJECT}»"
compose up -d --no-build --wait --wait-timeout 300
GATEWAY="$(compose ps -q gateway)"
E2E_PASSWORD="$(sed -n 's/^INITIAL_USER_PASSWORD=//p' "$HERE/e2e.env")"
echo "[test:e2e] running Chromium, Firefox and WebKit"
docker run --rm --network "container:$GATEWAY" --ipc=host --init \
  -e E2E_BASE_URL=http://localhost:8080 -e E2E_USER=ana.perez -e "E2E_PASSWORD=$E2E_PASSWORD" \
  -v "$OUT:/e2e/out" action-plan-e2e:0.8.1 npx playwright test "$@"
