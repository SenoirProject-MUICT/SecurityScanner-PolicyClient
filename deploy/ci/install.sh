#!/usr/bin/env bash
# Only for the disposable runner after stack.sh has removed its server.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
umask 077
tmp=$(mktemp -d)
local_project=zentralocaltest
# shellcheck source=deploy/ci/redact.sh
source deploy/ci/redact.sh
# On failure, show what the server parts said. Nothing is printed unless it can be redacted.
cleanup() {
  local status=$? name
  # Only root can read the file; the copy belongs to the runner.
  # shellcheck disable=SC2024
  if [[ $status != 0 ]] && sudo cat /etc/zentra/secrets.env >"$tmp/secrets" 2>/dev/null; then
    docker ps -a --filter label=com.docker.compose.project=zentra --format '{{.Names}}  {{.Status}}' || true
    for name in $(docker ps -a --filter label=com.docker.compose.project=zentra --format '{{.Names}}'); do
      echo "== $name"
      docker logs --tail 20 "$name" 2>&1 | redact_server_secrets "$tmp/secrets" || true
    done
  fi
  if [[ -d $tmp/local ]]; then
    docker ps -aq --filter "label=com.docker.compose.project=$local_project" | xargs -r docker rm -f
    docker network ls -q --filter "label=com.docker.compose.project=$local_project" | xargs -r docker network rm
    docker volume ls -q --filter "label=com.docker.compose.project=$local_project" | xargs -r docker volume rm
    sudo rm -rf -- "$tmp/local"
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
INSTALL_IP=$(ip -4 route get 1.1.1.1 | awk '/src/ {for(i=1;i<NF;i++) if ($i=="src") print $(i+1)}')
export INSTALL_IP INSTALL_SCRIPT="$tmp/install.sh"
# The pinned images come from the cache and keep their local tag but no registry digest. A pull
# during the install steps would add a digest to RepoDigests, so the pairs must stay the same.
pinned_images() {
  local ref
  while read -r ref; do
    echo "$ref $(docker image inspect --format '{{.RepoDigests}}' "${ref%%@*}")"
  done < <(node deploy/ci/images.mjs list)
}
node deploy/ci/install-release.mjs "$tmp"
docker build -q -t zentra-tools:test -f - "$tmp" <<'DOCKER'
FROM zentra-tools:ci
COPY . /test/
COPY cosign /usr/local/bin/cosign
COPY zentra ./zentra
COPY zentra-mac ./zentra-mac
DOCKER
browser() {
  if ! pnpm exec playwright test --config deploy/ci/playwright.config.ts "$@" >"$tmp/browser" 2>&1; then
    grep -E 'install\.[a-z-]+\.spec\.ts:[0-9]+' "$tmp/browser" | head -8
    exit 1
  fi
}
install_server() {
  { sudo sh "$INSTALL_SCRIPT" --yes --address "$INSTALL_IP" --https "$@"; } >"$tmp/output"
  grep -q 'Zentra is ready.' "$tmp/output"
  grep -Eq 'Setup code +[A-Z2-9-]{19} +\(works once, for 24 hours\)' "$tmp/output"
}
delete_server() {
  printf '%s\n' "$1" | sudo zentra uninstall --delete-data
  if docker volume inspect zentra_db >/dev/null 2>&1; then exit 1; fi
}
pinned_before=$(pinned_images)
browser install.questions.spec.ts
# Ctrl+C on a real terminal, once the given command succeeds. The installer must end, and soon.
interrupt() {
  local status=0 ready=$1
  shift
  : >"$tmp/interrupted"
  { for _ in {1..300}; do if eval "$ready" >/dev/null 2>&1; then break; fi; sleep 1; done; printf '\003'; sleep 20; } |
    timeout --foreground 360 script -qefc "sudo sh '$INSTALL_SCRIPT' $*" /dev/null >"$tmp/interrupted" || status=$?
  if [[ $status == 0 || $status == 124 ]]; then
    echo "Ctrl+C did not stop the installer (status $status)"
    sed -E 's/[A-Z2-9]{4}(-[A-Z2-9]{4}){3}/[code]/g' "$tmp/interrupted" | tail -n 8
    return 1
  fi
  for _ in {1..15}; do
    [[ -n $(docker ps -q --filter ancestor=zentra-tools:test) ]] || break
    sleep 1
  done
  [[ -z $(docker ps -q --filter ancestor=zentra-tools:test) ]]
  sudo flock -n /var/lib/zentra/server.lock true
}
# While it asks, and then while it starts the server. The next run continues.
# shellcheck disable=SC2016
interrupt 'grep -q "Address:" "$tmp/interrupted"'
# shellcheck disable=SC2016
interrupt '[[ -n $(docker ps -q --filter name=zentra-db-1) ]]' --yes --address "$INSTALL_IP"
install_server own
fingerprint=$(openssl s_client -connect "$INSTALL_IP:443" -noservername </dev/null 2>/dev/null |
  openssl x509 -noout -fingerprint -sha256 | cut -d= -f2)
grep -Fq "$fingerprint" "$tmp/output"
[[ $(docker exec -u postgres zentra-db-1 psql -XAt -d postgres -c "select enabled from public.feature_flags where key='openRegistration'") == f ]]
browser install.by-ip.spec.ts
sudo rm /opt/zentra/releases/1.4.0/router/Caddyfile
{ sudo sh "$INSTALL_SCRIPT" --yes; } >"$tmp/output"
browser install.again.spec.ts
# shellcheck disable=SC2024
if sudo sh "$INSTALL_SCRIPT" --yes --address 10.255.255.1 >"$tmp/output" 2>&1; then exit 1; fi
grep -q 'Nothing was changed.' "$tmp/output"
sudo zentra uninstall
sudo test -s /etc/zentra/secrets.env
docker volume inspect zentra_db >/dev/null
{ sudo sh "$INSTALL_SCRIPT" --yes; } >"$tmp/output"
if echo wrong | sudo zentra uninstall --delete-data; then exit 1; fi
delete_server "https://$INSTALL_IP"
install_server off --accept-no-encryption
browser install.http.spec.ts
delete_server "http://$INSTALL_IP"
pinned_after=$(pinned_images)
printf '%s\n' "$pinned_after"
[[ $pinned_after == "$pinned_before" ]] || { echo 'The installer pulled a pinned image'; exit 1; }

# Run the Darwin branch and its installed helper against Docker using the same release fixture.
# Only the OS check and the release transport are substituted.
mkdir -p "$tmp/local-bin"
cat >"$tmp/local-bin/uname" <<'SH'
#!/bin/sh
if [ "$1" = -s ]; then echo Darwin; else exec /usr/bin/uname "$@"; fi
SH
chmod +x "$tmp/local-bin/uname"
export ZENTRA_HOME="$tmp/local" ZENTRA_PROJECT="$local_project"
export PATH="$tmp/local-bin:$PATH"
sh "$INSTALL_SCRIPT" --port 18123 >"$tmp/local-output"
grep -Fq 'http://localhost:18123' "$tmp/local-output"
grep -Eq 'Setup code +[A-Z2-9-]{19}' "$tmp/local-output"
curl --fail --silent --retry 5 --retry-connrefused http://localhost:18123/ -o /dev/null
helper="$ZENTRA_HOME/bin/zentra"
"$helper" status | grep -F 'http://localhost:18123'
"$helper" backup
"$helper" backup --list | grep -F manual
"$helper" stop
[[ -z $(docker ps -q --filter "label=com.docker.compose.project=$local_project") ]]
