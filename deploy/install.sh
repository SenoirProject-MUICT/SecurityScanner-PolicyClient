#!/bin/sh
set -eu
# The release workflow fills both values in this file.
version='@VERSION@'
tools='@TOOLS_IMAGE@'
printf '\n  +--------+\n  | ZENTRA |\n  +--------+\n\n'
# macOS: Docker Desktop or OrbStack, a folder in your home, http://localhost. Linux is below.
if [ "$(uname -s)" = Darwin ]; then
  export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$HOME/.orbstack/bin"
  unset DOCKER_HOST DOCKER_CONTEXT
  fail() { echo "Zentra: $1" >&2; exit 1; }
  port=8080
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --help)
        cat <<'HELP'
sh install.sh [--port NUMBER]

Installs Zentra on this Mac. Docker Desktop or OrbStack must be running.

  --port NUMBER   open Zentra on http://localhost:NUMBER instead of 8080 (1024 to 65535)

Data and settings are kept in ~/.zentra (set ZENTRA_HOME to use another folder).
HELP
        exit 0 ;;
      --yes) shift ;;
      --port) [ "$#" -ge 2 ] || fail 'Use --port NUMBER.'; port=$2; shift 2 ;;
      *) fail "Option $1 is only for Linux servers. Run sh install.sh --help." ;;
    esac
  done
  case "$port" in ''|*[!0-9]*) fail 'Use a port from 1024 to 65535.' ;; esac
  [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || fail 'Use a port from 1024 to 65535.'
  [ "$(id -u)" != 0 ] || fail 'Run sh install.sh without sudo.'
  echo 'Checking Docker Desktop or OrbStack...'
  case "$(uname -m)" in arm64|x86_64) ;; *) fail 'Use a Mac with an Intel or Apple chip.' ;; esac
  command -v docker >/dev/null || fail 'Install Docker Desktop or OrbStack and try again.'
  endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}') || fail 'Select Docker Desktop or OrbStack and try again.'
  case "$endpoint" in unix:///*) ;; *) fail 'Select a local Docker context for Docker Desktop or OrbStack.' ;; esac
  docker info >/dev/null 2>&1 || fail 'Start Docker Desktop or OrbStack and try again.'
  docker compose version >/dev/null 2>&1 || fail 'Update Docker Desktop or OrbStack: Docker Compose is missing.'
  home=${ZENTRA_HOME:-$HOME/.zentra}
  printf '%s\n' "$home" | grep -Eq '^/[A-Za-z0-9_./-]+$' ||
    fail 'The folder path may only use letters, digits and _ . / -. Set ZENTRA_HOME to another folder.'
  printf '%s\n' "$tools" | grep -Eq '^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$' || fail 'Download install.sh from a published release.'
  project=${ZENTRA_PROJECT:-zentra}
  case "$project" in [!a-z]*|*[!a-z0-9]*) fail 'ZENTRA_PROJECT must use lowercase letters and digits and start with a letter.' ;; esac
  [ "${#project}" -le 24 ] || fail 'ZENTRA_PROJECT must be at most 24 characters.'
  umask 077
  mkdir -p "$home" && [ -w "$home" ] || fail "Cannot write to $home."
  home=$(cd "$home" && pwd -P)
  printf '%s\n' "$home" | grep -Eq '^/[A-Za-z0-9_./-]+$' || fail 'Set ZENTRA_HOME to a folder without spaces or special characters.'
  if [ ! -f "$home/etc/state.json" ]; then
    free=$(df -Pk "$home" | awk 'NR==2 {print $4}')
    [ "$free" -ge 4000000 ] || fail 'Free at least 4 GB of disk space and try again.'
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      fail "Port $port is in use. Run again with --port and a free port, for example --port 8081."
    fi
  fi
  mkdir -p "$home/etc" "$home/releases" "$home/state" "$home/bin"
  if ! docker image inspect "$tools" >/dev/null 2>&1; then
    echo 'Downloading the Zentra installer image...'
    trap 'fail "Docker image download interrupted."' INT TERM
    if docker pull "$tools"; then
      :
    else
      pull_status=$?
      case "$pull_status" in
        130|143) fail 'Docker image download interrupted.' ;;
        *)
          echo 'Zentra: Docker could not download the installer image. Check the connection to ghcr.io.' >&2
          echo 'If Docker reports unauthorized, run docker login ghcr.io with an account that has read access to the package.' >&2
          exit "$pull_status" ;;
      esac
    fi
    trap - INT TERM
  fi
  tty=
  if [ -t 0 ] && [ -t 1 ]; then tty=-t; fi
  # shellcheck disable=SC2086
  docker run --rm --init -i $tty --log-driver none \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$home:$home" -e "ZENTRA_HOME=$home" -e ZENTRA_PLATFORM=darwin -e "ZENTRA_PROJECT=$project" \
    "$tools" install.mjs "$version" "$tools" install --port "$port"
  # Only the standard install claims the shared command name.
  if [ "$home" = "$(cd "$HOME" && pwd -P)/.zentra" ] && [ "$project" = zentra ]; then
    for dir in /usr/local/bin "$HOME/.local/bin" /opt/homebrew/bin; do
      case ":$PATH:" in *":$dir:"*) ;; *) continue ;; esac
      if [ -L "$dir/zentra" ] && [ "$(readlink "$dir/zentra")" = "$home/bin/zentra" ]; then
        linked=$dir
        break
      fi
      if [ -d "$dir" ] && [ -w "$dir" ] && [ ! -e "$dir/zentra" ] && [ ! -L "$dir/zentra" ] &&
        ln -s "$home/bin/zentra" "$dir/zentra" 2>/dev/null; then
        linked=$dir
        break
      fi
    done
  fi
  if [ -n "${linked:-}" ]; then
    echo "  Command      zentra (in $linked)"
  else
    echo "  Command      $home/bin/zentra  (add $home/bin to your PATH to type just: zentra)"
  fi
  exit 0
fi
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
echo 'Checking Docker...'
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
if ! docker image inspect "$tools" >/dev/null 2>&1; then
  echo 'Downloading the Zentra installer image...'
  trap 'fail "Docker image download interrupted."' INT TERM
  if docker pull "$tools"; then
    :
  else
    pull_status=$?
    case "$pull_status" in
      130|143) fail 'Docker image download interrupted.' ;;
      *)
        echo 'Zentra: Docker could not download the installer image. Check the connection to ghcr.io.' >&2
        echo 'If Docker reports unauthorized, run docker login ghcr.io with an account that has read access to the package.' >&2
        exit "$pull_status" ;;
    esac
  fi
  trap - INT TERM
fi
tty=
if [ -t 0 ] && [ -t 1 ]; then tty=-t; fi
systemd_mount=
if [ -d /etc/systemd/system ]; then systemd_mount='-v /etc/systemd/system:/host-systemd'; fi
# shellcheck disable=SC2086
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
