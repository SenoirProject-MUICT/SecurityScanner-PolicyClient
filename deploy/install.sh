#!/bin/sh
set -eu
# The release workflow fills both values in this file.
version='@VERSION@'
tools='@TOOLS_IMAGE@'
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
fail() { echo "Zentra: $1" >&2; exit 1; }
case " $* " in *' --help '*)
  cat <<'HELP'
sudo sh install.sh [options]

  --address NAME                domain or IP address people will type
  --https auto|files|own|proxy|off
                                auto, files, own or proxy for a domain; own or off for an IP address
  --cert PATH                   certificate file for --https files
  --key PATH                    key file for --https files
  --proxy-ip IP                 IPv4 address of your proxy for --https proxy (default 127.0.0.1)
  --webhooks                    enable GitHub webhooks with --https files or proxy
  --yes                         ask no questions
  --accept-no-encryption        needed with --yes to turn encryption off
  --accept-other-address        use a domain that points to another address, for example on a cloud server
HELP
  exit 0 ;;
esac
[ "$(id -u)" = 0 ] || fail 'Run sudo sh install.sh.'
[ -r /etc/os-release ] || fail 'Use Ubuntu 24.04 or 26.04, or Debian 12 or 13.'
# shellcheck disable=SC1091
. /etc/os-release
case "$ID:$VERSION_ID:$(uname -m)" in
  ubuntu:24.04:*|ubuntu:26.04:*|debian:12:*|debian:13:*) ;;
  *) fail 'Use Ubuntu 24.04 or 26.04, or Debian 12 or 13.' ;;
esac
case "$(uname -m)" in x86_64|aarch64) ;; *) fail 'Use a 64-bit Intel, AMD or ARM server.' ;; esac
for tool in curl ip ss docker; do
  command -v "$tool" >/dev/null || fail "Install $tool and try again."
done
docker info >/dev/null 2>&1 || fail 'Start Docker and try again.'
docker compose version >/dev/null 2>&1 || fail 'Install Docker Compose and try again.'
[ "$(nproc)" -ge 2 ] || fail 'Use a server with at least two CPU cores.'
awk '/MemTotal/ {ok=$2>=3750000} END {exit !ok}' /proc/meminfo || fail 'Use a server with at least 4 GB of memory.'
root=$(docker info --format '{{.DockerRootDir}}')
df -Pk "$root" | awk 'NR==2 {ok=$2>=39000000 && $4>=6000000} END {exit !ok}' ||
  fail 'Use a 40 GB Docker disk with at least 6 GB free.'
ip=$(ip -4 route get 1.1.1.1 | awk '/src/ {for(i=1;i<NF;i++) if ($i=="src") {print $(i+1); exit}}')
[ -n "$ip" ] || fail 'Connect this server to the network and try again.'
if [ ! -f /etc/zentra/state.json ]; then
  ports=$(ss -Hlt '( sport = :80 or sport = :443 )') || fail 'Check ports 80 and 443.'
  [ -z "$ports" ] || fail 'Free ports 80 and 443 and try again.'
fi
headers=$(curl -qfsI --max-time 15 https://github.com 2>/dev/null) || fail 'Check the clock and the connection to GitHub.'
remote=$(printf '%s\n' "$headers" | awk 'tolower($1)=="date:" {$1="";print}' | tail -1)
now=$(date +%s)
stamp=$(date -d "$remote" +%s 2>/dev/null) || fail 'Check the server clock.'
[ -n "$remote" ] && [ "$((now-stamp))" -lt 300 ] && [ "$((stamp-now))" -lt 300 ] || fail 'Set the server clock and try again.'
printf '%s\n' "$tools" | grep -Eq '^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$' || fail 'Download install.sh from a published release.'
umask 077
install -d -m 700 /etc/zentra /opt/zentra/releases /var/lib/zentra
docker image inspect "$tools" >/dev/null 2>&1 || docker pull "$tools" >/dev/null 2>&1 ||
  fail 'Check the connection to ghcr.io and try again.'
tty=
if [ -t 0 ] && [ -t 1 ]; then tty=-t; fi
systemd_mount=
if [ -d /etc/systemd/system ]; then systemd_mount='-v /etc/systemd/system:/host-systemd'; fi
docker run --rm --init -i $tty --log-driver none --network host \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /etc/zentra:/etc/zentra -v /var/lib/zentra:/var/lib/zentra \
  -v /opt/zentra/releases:/opt/zentra/releases -v /usr/local/bin:/host-bin \
  $systemd_mount \
  "$tools" install.mjs "$version" "$tools" install "$ip" "$@"
if command -v systemctl >/dev/null 2>&1 && [ -f /etc/systemd/system/zentra-update.path ]; then
  systemctl daemon-reload
  systemctl enable zentra-update-pause.service zentra-update-recover.service
  systemctl enable --now zentra-update.path
fi
