#!/bin/sh
# run-as.sh <user>[:<group>] <command> [args…]
# Drops root privileges and runs the command, with whichever tool the image has: su-exec (Alpine),
# gosu (Debian, Ubuntu) or the setpriv of util-linux (almost every distribution; the setpriv applet
# of BusyBox cannot change the user, so it is never used). The user and the group may be names or
# numeric ids. Used by the entrypoints of the backend and s3 images.
set -eu
spec="$1"
shift
if command -v su-exec >/dev/null 2>&1; then exec su-exec "$spec" "$@"; fi
if command -v gosu >/dev/null 2>&1; then exec gosu "$spec" "$@"; fi
user="${spec%%:*}"
group="${spec#*:}"
[ "$group" = "$spec" ] && group=""
case "$user" in
  *[!0-9]*) uid="$(id -u "$user")" ;;
  *) uid="$user" ;;
esac
if [ -z "$group" ]; then
  case "$user" in
    *[!0-9]*) gid="$(id -g "$user")" ;;
    *) gid="$(id -g "$uid" 2>/dev/null || echo "$uid")" ;;
  esac
else
  case "$group" in
    *[!0-9]*) gid="$(getent group "$group" | cut -d: -f3)" ;;
    *) gid="$group" ;;
  esac
fi
if command -v setpriv >/dev/null 2>&1 && setpriv --help 2>&1 | grep -q -- '--reuid'; then
  exec setpriv --reuid="$uid" --regid="$gid" --clear-groups -- "$@"
fi
echo "run-as: no su-exec, gosu or setpriv of util-linux in this image (see ensure-packages.sh su-exec)" >&2
exit 1
