#!/bin/sh
# Start of the file storage (versitygw, POSIX backend). It starts as root only to adapt to the
# ./s3 folder of the computer, then runs as a normal user:
#  · it runs as the user that owns ./s3, so the files stay yours (you can copy or back up the
#    folder without changing its permissions). When the folder belongs to root (Docker created
#    it because it did not exist), it is handed to the «s3» user (uid 1000). PUID and PGID force
#    a specific user (the same variables as the API).
#  · new files are readable only by that user and its group (0640, folders 0750).
# The keys come from .env (S3_ACCESS_KEY and S3_SECRET_KEY, passed as ROOT_ACCESS_KEY and
# ROOT_SECRET_KEY, or as the files ROOT_ACCESS_KEY_FILE / ROOT_SECRET_KEY_FILE of Docker secrets):
# the API signs every request with them, nothing else can read or write.
set -e
DIR=/data
mkdir -p "$DIR/buckets" "$DIR/meta"
if [ "$(id -u)" = "0" ]; then
  OWNER="$(stat -c '%u:%g' "$DIR")"
  if [ -n "${PUID:-}" ]; then
    RUN_AS="${PUID}:${PGID:-$PUID}"
  elif [ "${OWNER%%:*}" != "0" ]; then
    RUN_AS="$OWNER"
  else
    chown -R s3:s3 "$DIR" 2>/dev/null || echo "[s3] WARNING: the permissions of ./s3 could not be adjusted"
    RUN_AS="s3:s3"
  fi
  # The two folders may have been created just now (as root)
  chown "$RUN_AS" "$DIR/buckets" "$DIR/meta" 2>/dev/null || true
  chmod 750 "$DIR/buckets" "$DIR/meta" 2>/dev/null || true
  exec su-exec "$RUN_AS" "$0" "$@"
fi
# Docker secrets (Swarm, stack.yml): the keys may come from files instead of the environment
if [ -n "${ROOT_ACCESS_KEY_FILE:-}" ]; then
  [ -r "$ROOT_ACCESS_KEY_FILE" ] || { echo "[s3] ROOT_ACCESS_KEY_FILE=$ROOT_ACCESS_KEY_FILE cannot be read" >&2; exit 1; }
  ROOT_ACCESS_KEY="$(tr -d '\r\n' < "$ROOT_ACCESS_KEY_FILE")"
  export ROOT_ACCESS_KEY
fi
if [ -n "${ROOT_SECRET_KEY_FILE:-}" ]; then
  [ -r "$ROOT_SECRET_KEY_FILE" ] || { echo "[s3] ROOT_SECRET_KEY_FILE=$ROOT_SECRET_KEY_FILE cannot be read" >&2; exit 1; }
  ROOT_SECRET_KEY="$(tr -d '\r\n' < "$ROOT_SECRET_KEY_FILE")"
  export ROOT_SECRET_KEY
fi
if [ -z "${ROOT_ACCESS_KEY:-}" ] || [ -z "${ROOT_SECRET_KEY:-}" ]; then
  echo "[s3] S3_ACCESS_KEY and S3_SECRET_KEY must be set in .env" >&2
  exit 1
fi
if [ ! -w "$DIR/buckets" ] || [ ! -w "$DIR/meta" ]; then
  echo "[s3] ./s3 is not writable by uid $(id -u): fix its owner (chown -R $(id -u):$(id -g) s3) or set PUID/PGID in .env" >&2
  exit 1
fi
umask 027
exec versitygw \
  --port ":${S3_PORT:-7070}" \
  --health /health \
  posix \
  --sidecar "$DIR/meta" \
  --dir-perms 0750 \
  --file-perms 0640 \
  "$DIR/buckets"
