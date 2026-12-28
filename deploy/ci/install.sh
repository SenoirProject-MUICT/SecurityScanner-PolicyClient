#!/usr/bin/env bash
# Only for the disposable runner after stack.sh has removed its server.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
umask 077
tmp=$(mktemp -d)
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
  rm -rf "$tmp"
}
trap cleanup EXIT
INSTALL_IP=$(ip -4 route get 1.1.1.1 | awk '/src/ {for(i=1;i<NF;i++) if ($i=="src") print $(i+1)}')
export INSTALL_IP INSTALL_SCRIPT="$tmp/install.sh"
node deploy/ci/install-release.mjs "$tmp"
docker build -q -t zentra-tools:test -f - "$tmp" <<'DOCKER'
FROM zentra-tools:ci
COPY . /test/
COPY cosign /usr/local/bin/cosign
COPY zentra ./zentra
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
browser install.questions.spec.ts
install_server own
fingerprint=$(openssl s_client -connect "$INSTALL_IP:443" -noservername </dev/null 2>/dev/null |
  openssl x509 -noout -fingerprint -sha256 | cut -d= -f2)
grep -Fq "$fingerprint" "$tmp/output"
[[ $(docker exec -u postgres zentra-db-1 psql -XAt -d postgres -c "select enabled from public.feature_flags where key='openRegistration'") == f ]]
browser install.by-ip.spec.ts
sudo rm /opt/zentra/releases/1.4.0/router/Caddyfile
{ sudo sh "$INSTALL_SCRIPT" --yes; } >"$tmp/output"
browser install.again.spec.ts
sudo zentra uninstall
sudo test -s /etc/zentra/secrets.env
docker volume inspect zentra_db >/dev/null
{ sudo sh "$INSTALL_SCRIPT" --yes; } >"$tmp/output"
if echo wrong | sudo zentra uninstall --delete-data; then exit 1; fi
delete_server "https://$INSTALL_IP"
install_server off --accept-no-encryption
browser install.http.spec.ts
delete_server "http://$INSTALL_IP"
