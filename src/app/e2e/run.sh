#!/bin/sh
# ─────────────────────────────────────────────────────────────────────────────
#  npm run qa:e2e (REQ_TEST_E2E): browser tests of the FINAL images.
#   1. builds the images of compose.yml (their Dockerfiles run lint, typecheck and the tests: a
#      failing check stops here) and the Playwright image (src/app/e2e/Dockerfile)
#   2. starts a throw-away stack, project «ape2e», with e2e.env and a temporary S3 folder
#   3. runs Chromium, Firefox and WebKit inside the network of its gateway (http://localhost:8080:
#      a secure context, so the service worker and the offline cache work)
#   4. keeps the report in src/app/e2e/out/ (HTML report, traces of failures) and removes the
#      throw-away stack: its containers, and the volumes of THAT project only
#  E2E_NO_BUILD=1 reuses images already built.  E2E_KEEP=1 leaves the stack running.
#  Arguments are passed to Playwright (for example: --project=chromium).
#  Needs Docker (with Compose). Uses about 2.5 GB for the Playwright image.
#  The same tests run against the stack built from the sources with npm run qa:docker.
# ─────────────────────────────────────────────────────────────────────────────
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
PROJECT="ape2e"
VERSION="$(node -p "require('$ROOT/src/package.json').version")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ap-e2e.XXXXXX")"
OUT="$HERE/out"
mkdir -p "$WORK/s3" "$OUT"
# !override replaces the env_file of compose.yml (the .env of an installation) instead of adding to
# it: the throw-away stack never reads the settings or the passwords of an installation
cat > "$WORK/override.yml" <<YAML
services:
  migrate:
    env_file: !override ["$HERE/e2e.env"]
  backend:
    env_file: !override ["$HERE/e2e.env"]
  backup:
    env_file: !override ["$HERE/e2e.env"]
  s3:
    volumes:
      - "$WORK/s3:/data"
YAML
compose() { IMAGE_TAG="$VERSION" docker compose -p "$PROJECT" --env-file "$HERE/e2e.env" -f "$ROOT/compose.yml" -f "$WORK/override.yml" "$@"; }

cleanup() {
  status=$?
  set +e
  if [ "${E2E_KEEP:-}" != "1" ]; then
    compose down --remove-orphans >/dev/null 2>&1
    # Only the volumes of the throw-away project (never those of an installation)
    for v in pgdata pgbackup gateway-key plan-secrets; do docker volume rm "${PROJECT}_${v}" >/dev/null 2>&1; done
    rm -rf "$WORK"
  fi
  echo "[qa:e2e] done (exit $status); report: $OUT/report/index.html"
  exit $status
}
trap cleanup EXIT INT TERM

if [ "${E2E_NO_BUILD:-}" != "1" ]; then
  echo "[qa:e2e] building the images ${VERSION} (with their checks)"
  compose build
fi
# BUILD_CA_FILE of the shell: the authority of a proxy that inspects TLS (as for docker compose build)
CA="${BUILD_CA_FILE:-}"
if [ -n "$CA" ]; then
  docker build -q --secret "id=build_ca,src=$CA" -f "$ROOT/src/app/e2e/Dockerfile" -t "action-plan-e2e:$VERSION" "$ROOT" >/dev/null
else
  docker build -q -f "$ROOT/src/app/e2e/Dockerfile" -t "action-plan-e2e:$VERSION" "$ROOT" >/dev/null
fi
echo "[qa:e2e] starting the throw-away stack «${PROJECT}»"
compose up -d --no-build --wait --wait-timeout 300
GATEWAY="$(compose ps -q gateway)"
E2E_PASSWORD="$(sed -n 's/^INITIAL_USER_PASSWORD=//p' "$HERE/e2e.env")"
E2E_ADMIN_PASSWORD="$(sed -n 's/^ADMIN_PASSWORD=//p' "$HERE/e2e.env")"
echo "[qa:e2e] running Chromium, Firefox and WebKit"
docker run --rm --network "container:$GATEWAY" --ipc=host --init \
  -e E2E_BASE_URL=http://localhost:8080 -e E2E_USER=ana.perez -e "E2E_PASSWORD=$E2E_PASSWORD" \
  -e E2E_ADMIN=admin -e "E2E_ADMIN_PASSWORD=$E2E_ADMIN_PASSWORD" \
  -v "$OUT:/e2e/out" "action-plan-e2e:$VERSION" npx playwright test "$@"
