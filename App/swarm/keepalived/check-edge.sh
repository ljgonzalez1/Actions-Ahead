#!/bin/sh
# Install on each edge host, not in a Swarm service. Every probe verifies the
# *local* TLS listener and its certificate before VRRP considers the host healthy.
set -eu
: "${AP_HEALTH_HOST:?Set AP_HEALTH_HOST to the public frontend FQDN}"
PORT="${AP_HEALTH_PORT:-443}"
case "$PORT" in *[!0-9]*|'') exit 1 ;; esac
case "$AP_HEALTH_HOST" in *[!a-zA-Z0-9.-]*|'') exit 1 ;; esac
BASE="https://$AP_HEALTH_HOST:$PORT"
for path in /gateway-health /readyz /api/ready; do
  curl --silent --show-error --fail --max-time 3 --connect-timeout 1 \
    --resolve "$AP_HEALTH_HOST:$PORT:127.0.0.1" "$BASE$path" >/dev/null || exit 1
done
