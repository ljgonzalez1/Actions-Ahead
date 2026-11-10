#!/bin/sh
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
  echo 'Usage: probe.sh https://frontend-origin [https://api-origin] [test-share-token]' >&2
  exit 2
fi
site=${1%/}
api=${2:-$site}
api=${api%/}
case "$site $api" in https://*" https://"*) ;; *) echo 'HTTPS is required' >&2; exit 2;; esac
probe() { curl --silent --show-error --fail --connect-timeout 7 --max-time 26 "$@"; }
probe "$site/healthz" >/dev/null
probe "$site/" >/dev/null
probe "$api/api/health" >/dev/null
if [ "$#" -eq 3 ]; then
  case "$3" in ''|*[!a-z0-9]*) echo 'Invalid share token' >&2; exit 2;; esac
  [ "${#3}" -eq 16 ] || exit 2
  probe "$site/shr/$3" >/dev/null
  probe "$api/api/share/$3" >/dev/null
fi
printf '%s\n' 'HTTPS, site and API readiness probes passed.'
