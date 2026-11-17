#!/bin/sh
# ─────────────────────────────────────────────────────────────────────────────
#  ensure-packages.sh <capability>…   (used by every Dockerfile of Action Plan)
#
#  The base images are configurable (.env: APP_NODE_BUILD_IMAGE, GATEWAY_NGINX_IMAGE…): Alpine by
#  default, but a Debian/Ubuntu (slim or full), Fedora/RHEL or openSUSE base works too. This script
#  checks each capability first and installs only what is missing, with the package manager the image
#  has (apk, apt-get, microdnf, dnf, yum or zypper), then cleans the package caches.
#
#  Capabilities:
#    tzdata           the time zone database (/usr/share/zoneinfo), for TZ=America/Santiago…
#    su-exec          a way to drop root privileges: su-exec, gosu or the setpriv of util-linux
#                     (run-as.sh uses any; the setpriv applet of BusyBox cannot change the user)
#    wget             an HTTP client for health checks (busybox wget counts)
#    ca-certificates  the certificate authorities (HTTPS to external S3, SMTP over TLS, push)
#    procps           ps/pgrep (process checks of the test stages)
#
#  BUILD_CA (optional): a file with the certificate authority of a proxy that inspects TLS (the
#  build secret «build_ca», BUILD_CA_FILE of .env). The package manager trusts it through a
#  temporary bundle of its own; the bundle of the image is never changed, so it never stays there.
#
#  Exit codes: 0 everything present (or installed), 2 a capability is unknown, 3 something is
#  missing and the image has no supported package manager.
# ─────────────────────────────────────────────────────────────────────────────
set -eu

have() { command -v "$1" >/dev/null 2>&1; }
# setpriv counts only when it can change the user (util-linux): the applet of BusyBox (Alpine 3.24+)
# has no --reuid
full_setpriv() { have setpriv && setpriv --help 2>&1 | grep -q -- '--reuid'; }

present() {
  case "$1" in
    tzdata) [ -e /usr/share/zoneinfo/UTC ] && [ -e /usr/share/zoneinfo/America/Santiago ] ;;
    su-exec) have su-exec || have gosu || full_setpriv ;;
    wget) have wget ;;
    ca-certificates) [ -s /etc/ssl/certs/ca-certificates.crt ] || [ -s /etc/pki/tls/certs/ca-bundle.crt ] || [ -s /etc/ssl/ca-bundle.pem ] ;;
    procps) have ps && have pgrep ;;
    *) echo "ensure-packages: unknown capability «$1»" >&2; exit 2 ;;
  esac
}

manager() {
  for m in apk apt-get microdnf dnf yum zypper; do
    if have "$m"; then echo "$m"; return 0; fi
  done
  echo none
}

# The package that provides a capability with each package manager
package() {
  case "$1:$2" in
    tzdata:zypper) echo timezone ;;
    tzdata:*) echo tzdata ;;
    su-exec:apk) echo su-exec ;;
    su-exec:apt-get) echo gosu ;;
    su-exec:*) echo util-linux ;;
    wget:*) echo wget ;;
    ca-certificates:*) echo ca-certificates ;;
    procps:apk) echo procps ;;
    procps:microdnf | procps:dnf | procps:yum) echo procps-ng ;;
    procps:*) echo procps ;;
  esac
}

missing=""
for cap in "$@"; do
  present "$cap" || missing="$missing $cap"
done
if [ -z "$missing" ]; then
  echo "ensure-packages: present:$( printf ' %s' "$@" )"
  exit 0
fi

pm="$(manager)"
if [ "$pm" = none ]; then
  echo "ensure-packages: missing$missing and this image has no supported package manager (apk, apt-get, microdnf, dnf, yum, zypper)" >&2
  exit 3
fi
pkgs=""
for cap in $missing; do pkgs="$pkgs $(package "$cap" "$pm")"; done
echo "ensure-packages: installing$pkgs with $pm (missing:$missing)"
# The authority of BUILD_CA, added to a temporary copy of the bundle of the image (removed at the end)
apt_ca=""
if [ -n "${BUILD_CA:-}" ] && [ -s "$BUILD_CA" ]; then
  tmp_bundle="$(mktemp)"
  for b in /etc/ssl/certs/ca-certificates.crt /etc/pki/tls/certs/ca-bundle.crt /etc/ssl/ca-bundle.pem; do
    if [ -s "$b" ]; then cat "$b" > "$tmp_bundle"; break; fi
  done
  cat "$BUILD_CA" >> "$tmp_bundle"
  export SSL_CERT_FILE="$tmp_bundle" CURL_CA_BUNDLE="$tmp_bundle"
  apt_ca="-o Acquire::https::CaInfo=$tmp_bundle"
  trap 'rm -f "$tmp_bundle"' EXIT
  echo "ensure-packages: trusting the authority of BUILD_CA while installing"
fi
# shellcheck disable=SC2086 # the package list (and the apt option) are meant to be split
case "$pm" in
  apk) apk add --no-cache $pkgs ;;
  apt-get)
    export DEBIAN_FRONTEND=noninteractive
    apt-get $apt_ca update -qq
    apt-get $apt_ca install -y -qq --no-install-recommends $pkgs
    rm -rf /var/lib/apt/lists/*
    ;;
  microdnf) microdnf install -y $pkgs && microdnf clean all ;;
  dnf) dnf install -y -q $pkgs && dnf clean all ;;
  yum) yum install -y -q $pkgs && yum clean all ;;
  zypper) zypper --non-interactive install --no-recommends $pkgs && zypper clean --all ;;
esac
for cap in $missing; do
  present "$cap" || { echo "ensure-packages: «$cap» is still missing after installing it with $pm" >&2; exit 3; }
done
echo "ensure-packages: done"
