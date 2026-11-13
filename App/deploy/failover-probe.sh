#!/bin/sh
# Use from a third host outside the ingress pair. This script only performs reads.
set -eu

if [ "$#" -ne 6 ] && [ "$#" -ne 7 ]; then
  echo 'Usage: failover-probe.sh before|after site-host api-host vip-ip edge-a-ip edge-b-ip [share-token]' >&2
  exit 2
fi
mode=$1
site=$2
api=$3
vip=$4
first=$5
second=$6
share=${7:-}
for host in "$site" "$api"; do
  case "$host" in ''|*[!a-zA-Z0-9.-]*) echo 'Expected an HTTPS hostname without a port' >&2; exit 2;; esac
done
for address in "$vip" "$first" "$second"; do
  case "$address" in ''|*[!0-9.]*) echo 'Expected IPv4 ingress and VIP addresses' >&2; exit 2;; esac
done
if [ "$vip" = "$first" ] || [ "$vip" = "$second" ] || [ "$first" = "$second" ]; then
  echo 'Use distinct addresses for the VIP and the two ingress hosts.' >&2
  exit 2
fi
if [ -n "$share" ]; then
  case "$share" in *[!a-z0-9]*) echo 'Invalid share token' >&2; exit 2;; esac
  [ "${#share}" -eq 16 ] || exit 2
fi

probe() {
  hostname=$1
  address=$2
  path=$3
  headers=$(curl -fsS --connect-timeout 3 --max-time 5 --resolve "$hostname:443:$address" -D - -o /dev/null "https://$hostname$path") || return 1
  printf '%s\n' "$headers" |
    awk -F ': *' 'tolower($1)=="x-plan-ingress" {gsub(/\r/, "", $2); if ($2 ~ /^[a-zA-Z0-9_-]+$/) print $2}'
}

check_ingress() {
  site_id=$(probe "$site" "$1" /healthz)
  [ -n "$site_id" ] || return 1
  api_id=$(probe "$api" "$1" /api/health)
  [ "$api_id" = "$site_id" ] || return 1
  if [ -n "$share" ]; then
    [ "$(probe "$site" "$1" "/shr/$share")" = "$site_id" ] || return 1
    [ "$(probe "$api" "$1" "/api/share/$share")" = "$site_id" ] || return 1
  fi
  printf '%s\n' "$site_id"
}

case "$mode" in
  before)
    first_id=$(check_ingress "$first")
    second_id=$(check_ingress "$second")
    if [ "$first_id" = "$second_id" ]; then echo 'Use a different EDGE_ID on each ingress host.' >&2; exit 1; fi
    active=$(check_ingress "$vip")
    [ "$active" = "$first_id" ] || [ "$active" = "$second_id" ]
    printf 'Ingress %s and %s passed. Active ingress %s.\n' "$first_id" "$second_id" "$active"
    ;;
  after)
    previous=${PLAN_PREVIOUS_INGRESS_ID:?Set PLAN_PREVIOUS_INGRESS_ID from the baseline output}
    case "$previous" in *[!a-zA-Z0-9_-]*) echo 'Invalid ingress ID' >&2; exit 2;; esac
    start=$(date +%s)
    while [ "$(($(date +%s) - start))" -le 30 ]; do
      active=$(check_ingress "$vip" 2>/dev/null) || active=
      elapsed=$(($(date +%s) - start))
      if [ -n "$active" ] && [ "$active" != "$previous" ] && [ "$elapsed" -le 30 ]; then
        printf 'VIP reached ingress %s after %s seconds from the start of the probe.\n' "$active" "$elapsed"
        exit 0
      fi
      sleep 1
    done
    echo 'The VIP did not recover on the other ingress during the probe.' >&2
    exit 1
    ;;
  *) echo 'Use before or after.' >&2; exit 2;;
esac
