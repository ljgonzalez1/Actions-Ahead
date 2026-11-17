#!/bin/sh
# Start of the API containers (serve and migrate). They start as root only to adapt to the
# folders they share with the computer and with the gateway, then run as a normal user:
#  · DATA_DIR (/app/data) may be a folder of the computer: the API runs as the user that owns it,
#    so nothing it writes changes the permissions of your files. When the folder belongs to root
#    (Docker created it), it is handed to the «node» user. PUID and PGID force a specific user.
#  · /run/gateway is the volume where «migrate» writes the key the gateway sends with every
#    request: it belongs to the same user, and the key file is readable only by it (and root).
#  · /run/plan-secrets is the volume where «migrate» writes the key of stored secrets (the SMTP
#    password of the mail panel) when SECRETS_KEY is empty: same treatment.
#  Privileges are dropped with run-as (src/docker/run-as.sh: su-exec, gosu or setpriv, whichever the
#  base image has), so any variant of the node image works.
set -e
DIR="${DATA_DIR:-/app/data}"
KEY_DIR="$(dirname "${GATEWAY_KEY_FILE:-/run/gateway/key}")"
SECRETS_DIR="$(dirname "${SECRETS_KEY_FILE:-/run/plan-secrets/key}")"
mkdir -p "$DIR"
if [ "$(id -u)" = "0" ]; then
  OWNER="$(stat -c '%u:%g' "$DIR")"
  if [ -n "${PUID:-}" ]; then
    RUN_AS="${PUID}:${PGID:-$PUID}"
  elif [ "${OWNER%%:*}" != "0" ]; then
    RUN_AS="$OWNER"
  else
    chown -R node:node "$DIR" 2>/dev/null || echo "[plan] WARNING: the permissions of $DIR could not be adjusted"
    RUN_AS="node"
  fi
  for dir in "$KEY_DIR" "$SECRETS_DIR"; do
    if [ -d "$dir" ]; then
      chown "$RUN_AS" "$dir" 2>/dev/null || true
      chmod 700 "$dir" 2>/dev/null || true
      [ -f "$dir/key" ] && chown "$RUN_AS" "$dir/key" 2>/dev/null || true
    fi
  done
  exec run-as "$RUN_AS" "$@"
fi
exec "$@"
