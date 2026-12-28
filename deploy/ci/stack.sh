#!/usr/bin/env bash
# Build the images, start the whole server set and check that it answers through the web container
# only. For a disposable Linux Actions runner: it takes ports 80 and 443.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
umask 077
tmp=$(mktemp -d)
export COMPOSE_PROJECT_NAME="zentra-stack-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
# shellcheck source=deploy/ci/env.sh
source deploy/ci/env.sh
# shellcheck source=deploy/ci/logs.sh
source deploy/ci/logs.sh
# shellcheck source=deploy/ci/forwarded.sh
source deploy/ci/forwarded.sh
export ZENTRA_UPDATE_DIR="$tmp/update" ZENTRA_CERT_DIR="$tmp/certs"
# The runner's own proxy holds port 443 of 127.0.0.2, so "every address" cannot be taken here.
export ZENTRA_BIND_ADDRESS=127.0.0.1
mkdir "$ZENTRA_CERT_DIR"
# As the installer will: the API (user 10001) may write requests, the helper (root) writes status.
sudo install -d -o 10001 -g 10001 -m 0750 "$ZENTRA_UPDATE_DIR"

# The pinned third-party images, read from deploy/compose.yml only. A normal run finds them in the
# GitHub Actions cache (ZENTRA_IMAGE_CACHE); otherwise it pulls them by their pinned digest once and
# keeps them there. Docker's classic image store drops the registry digest when a saved image is
# loaded, so the images are used by their local tag: the override points the same services at it.
mapfile -t images < <(node deploy/ci/images.mjs list)
[[ ${#images[@]} -gt 0 ]] || { echo 'No pinned images found in deploy/compose.yml' >&2; exit 1; }
node deploy/ci/images.mjs override "$tmp/compose.images.yml"
image_cache=${ZENTRA_IMAGE_CACHE:-}
compose() { docker compose -f deploy/compose.yml -f "$tmp/compose.images.yml" -f deploy/compose.ports.yml "$@"; }
# Logs with every secret of this run removed, also if a part ever printed one.
redact_secrets() {
  local key expressions=()
  for key in DB_PASSWORD AUTH_DB_PASSWORD STORAGE_DB_PASSWORD REST_DB_PASSWORD JWT_SECRET \
    JOIN_CODE_ENCRYPTION_KEY EMAIL_ENCRYPTION_KEY ANON_KEY SERVICE_ROLE_KEY; do
    [[ -n ${!key:-} ]] && expressions+=(-e "s|${!key}|<$key>|g")
  done
  if [[ -n ${STACK_SETUP_CODE:-} ]]; then
    expressions+=(-e "s|${STACK_SETUP_CODE}|<STACK_SETUP_CODE>|g")
  fi
  sed "${expressions[@]}"
}
redacted_logs() {
  compose logs --no-color "$@" 2>&1 | redact_secrets
}
cleanup() {
  local status=$?
  if [[ $status != 0 ]]; then compose ps -a || true; redacted_logs --tail 40 || true; fi
  compose down --volumes >/dev/null 2>&1 || true
  docker rm -f "$COMPOSE_PROJECT_NAME-proxy" >/dev/null 2>&1 || true
  remove_forwarded_check
  sudo rm -rf "$tmp"
}
trap cleanup EXIT
fail() { echo "::error::$*"; exit 1; }
step() { echo "== $*"; }

# The registries refuse pulls now and then with "toomanyrequests"; what did arrive is kept, so trying
# again a little later works. Any other failure stops at once.
retry_pull() {
  local attempt
  for attempt in 1 2 3 4; do
    if "$@" 2>&1 | tee "$tmp/pull.log"; then return 0; fi
    if [[ $attempt == 4 ]] || ! grep -qiE 'toomanyrequests|rate exceeded|data limit exceeded|429 too many' "$tmp/pull.log"; then return 1; fi
    echo "::warning::Registry limit while pulling images (attempt $attempt of 4); retrying in $((attempt * 30))s"
    sleep $((attempt * 30))
  done
}

# A loaded image has its local tag but no registry digest; the lock records the image ID each pinned
# digest was pulled as, and a hit is used only when every loaded image ID still matches it.
images_from_cache() {
  local ref id tag
  [[ -n $image_cache && -f $image_cache/images.tar && -f $image_cache/images.lock ]] || return 1
  step 'Restore the pinned images from the cache'
  docker load --quiet --input "$image_cache/images.tar" || return 1
  for ref in "${images[@]}"; do
    id=$(awk -v ref="$ref" '$1 == ref { print $2 }' "$image_cache/images.lock")
    tag=${ref%%@*}
    [[ -n $id && $(docker image inspect --format '{{.Id}}' "$tag" 2>/dev/null || true) == "$id" ]] || return 1
    echo "Restored from the cache: $ref ${id}"
  done
}
digest_ref() {
  local name=${1%@*}
  printf '%s@%s\n' "${name%:*}" "${1#*@}"
}
images_from_registry() {
  local ref id tag
  local tags=() lock=()
  step 'Pull the pinned images by digest'
  for ref in "${images[@]}"; do
    retry_pull docker pull --quiet "$ref"
  done
  for ref in "${images[@]}"; do
    id=$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null ||
      docker image inspect --format '{{.Id}}' "$(digest_ref "$ref")")
    tag=${ref%%@*}
    docker tag "$id" "$tag"
    lock+=("$ref $id")
    tags+=("$tag")
  done
  [[ -n $image_cache ]] || return 0
  mkdir -p "$image_cache"
  printf '%s\n' "${lock[@]}" >"$image_cache/images.lock"
  step 'Keep the pinned images for the next run'
  docker save --output "$image_cache/images.tar" "${tags[@]}"
}

step 'Build the images'
if ! images_from_cache; then
  if [[ -n $image_cache && -f $image_cache/images.tar ]]; then
    echo '::warning::The cached images do not match deploy/compose.yml; pulling them again'
  fi
  images_from_registry
fi
retry_pull compose build --quiet
step 'Start everything and wait until it is healthy'
compose up -d --wait --wait-timeout 300

web() { curl --silent --show-error --insecure --max-time 20 --resolve zentra.test:443:127.0.0.1 --resolve zentra.test:80:127.0.0.1 "$@"; }
status() { web --output /dev/null --write-out '%{http_code}' "$@"; }

step 'The first page and the API answer through the web container'
page=$(web --fail --dump-header "$tmp/headers" https://zentra.test/)
[[ $page == *'<div id="root">'* ]] || fail 'The first page did not load'
grep -qi "^content-security-policy: default-src 'self'; script-src 'self' 'sha256-" "$tmp/headers" || fail 'No content security policy'
[[ $(web --fail https://zentra.test/api/v1/health) == '{"status":"ok"}' ]] || fail 'API health'
# Reads a table the migrations made, through the router and REST.
[[ $(web --fail https://zentra.test/api/v1/health/ready) == '{"status":"ok"}' ]] || fail 'The API cannot reach the database'
[[ $(status http://zentra.test/) == 308 ]] || fail 'HTTP does not lead to HTTPS'
for path in auth/v1/health rest/v1/ storage/v1/status; do
  [[ $(status "https://zentra.test/$path") == 404 ]] || fail "/$path is open through the web container"
done

step 'Nothing else has a way in'
# shellcheck disable=SC2016 # a Go template, not shell variables
published=$(compose ps -q | xargs docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}{{range $port, $hosts := .HostConfig.PortBindings}} {{$port}}{{end}}' | awk 'NF > 1' )
[[ $published == 'web 8080/tcp 8443/tcp' ]] || fail "Published ports: $published"

step 'The API gets the visitor address, whatever the visitor sends'
check_forwarded_address

step 'The API reads the status file of the update helper'
echo '{"state": "running", "paused": true}' | sudo tee "$ZENTRA_UPDATE_DIR/status.json" >/dev/null
sudo chmod 0644 "$ZENTRA_UPDATE_DIR/status.json"
[[ $(status https://zentra.test/api/v1/setup) == 503 ]] || fail 'The API did not pause'
sudo rm "$ZENTRA_UPDATE_DIR/status.json"
[[ $(status https://zentra.test/api/v1/setup) == 200 ]] || fail 'The API did not open again'

step 'Apply every migration and complete setup through Chromium'
STACK_REST_IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q rest)")
[[ $STACK_REST_IP =~ ^[0-9]+(\.[0-9]+){3}$ ]] || fail 'REST IP missing'
STACK_SETUP_CODE=$(compose exec -T api python -m policydesk_api.platform_cli setup-code | awk '/Setup code:/ {print $3}')
[[ -n $STACK_SETUP_CODE ]] || fail 'Setup code not issued'
export STACK_REST_IP STACK_SETUP_CODE
# Browser errors can include field values. Only publish source locations and explicit SAFE lines.
if ! pnpm exec playwright test --config deploy/ci/playwright.config.ts migrations.apply.spec.ts stack.smoke.spec.ts >"$tmp/browser.log" 2>&1; then
  grep -Eo '(stack\.smoke|migrations\.apply)\.spec\.ts:[0-9]+:[0-9]+' "$tmp/browser.log" | sort -u | head -20 || true
  grep -E 'SAFE: ' "$tmp/browser.log" | redact_secrets | head -n 40 || true
  fail 'Server tests failed'
fi

check_logs() {
  local keys=(DB_PASSWORD AUTH_DB_PASSWORD STORAGE_DB_PASSWORD REST_DB_PASSWORD JWT_SECRET
    JOIN_CODE_ENCRYPTION_KEY EMAIL_ENCRYPTION_KEY ANON_KEY SERVICE_ROLE_KEY STACK_SETUP_CODE)
  if logs_hold_no_secret "${keys[@]}"; then return 0; fi
  local svc key
  for svc in $(compose config --services); do
    compose logs --no-color "$svc" >"$tmp/svc.log" 2>/dev/null || continue
    for key in "${keys[@]}"; do
      if grep -qF -- "${!key}" "$tmp/svc.log"; then
        echo "Log match: service=$svc key=$key" >&2
      fi
    done
  done
  fail 'The log check failed'
}
check_logs

step 'Keep a physical backup outside the database container'
backup() {
  compose exec -T -u postgres db pg_basebackup -h /var/run/postgresql -U postgres -D /tmp/backup-check --checkpoint=fast
}
old_db=$(compose ps -q db)
backup
docker cp "$old_db:/tmp/backup-check" - >"$tmp/backup.tar"

step 'Replace the containers, verify the saved backup and take another'
compose up -d --force-recreate --wait --wait-timeout 300
[[ $(compose ps -q db) != "$old_db" ]] || fail 'Database was not replaced'
[[ $(web --fail https://zentra.test/api/v1/health/ready) == '{"status":"ok"}' ]] || fail 'Not ready after a restart'
docker cp -a - "$(compose ps -q db):/tmp" <"$tmp/backup.tar"
compose exec -T -u postgres db pg_verifybackup /tmp/backup-check
compose exec -T -u postgres db rm -rf /tmp/backup-check
backup
compose exec -T -u postgres db pg_verifybackup /tmp/backup-check

step 'The job runner stays up and no log holds a secret'
job=$(compose ps -q jobs)
[[ -n $job && $(docker inspect --format '{{.State.Running}} {{.RestartCount}}' "$job") == 'true 0' ]] || fail 'The job runner is not running'
check_logs

step 'Serve the supplied certificate and verify its name and trust chain'
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=zentra.test -addext subjectAltName=DNS:zentra.test \
  -out "$ZENTRA_CERT_DIR/cert.pem" -keyout "$ZENTRA_CERT_DIR/key.pem" 2>/dev/null
sudo chown 10001 "$ZENTRA_CERT_DIR/key.pem"
chmod 755 "$ZENTRA_CERT_DIR"
chmod 644 "$ZENTRA_CERT_DIR/cert.pem"
export ZENTRA_CONNECTION=files
restart_site() {
  docker compose -f deploy/compose.yml -f "deploy/compose.$1.yml" up -d --no-deps --wait --wait-timeout 90 api web
}
restart_site ports
trusted() {
  curl -fsS --max-time 10 --resolve zentra.test:443:127.0.0.1 --cacert "$ZENTRA_CERT_DIR/cert.pem" https://zentra.test/api/v1/health/ready
}
[[ $(trusted) == '{"status":"ok"}' ]] || fail 'Company certificate'
check_logs

step 'Serve plain HTTP without redirecting'
export ZENTRA_CONNECTION=http ZENTRA_SITE_ADDRESS=:8080 SITE_URL=http://zentra.test
restart_site ports
[[ $(web --fail http://zentra.test/api/v1/health/ready) == '{"status":"ok"}' ]] || fail 'Plain HTTP'
check_logs

step 'Reach the loopback port through a company HTTPS proxy'
export ZENTRA_CONNECTION=proxy SITE_URL=https://zentra.test
restart_site proxy
[[ $(docker compose -f deploy/compose.yml -f deploy/compose.proxy.yml port web 8080) == 127.0.0.1:8080 ]] || fail 'Proxy binding'
printf '{
 admin off
 auto_https disable_redirects
}
zentra.test {
 bind 127.0.0.1
 tls /certs/cert.pem /certs/key.pem
 reverse_proxy 127.0.0.1:8080
}
' >"$tmp/Caddyfile"
docker run -d --network host --name "$COMPOSE_PROJECT_NAME-proxy" \
  -v "$tmp/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$ZENTRA_CERT_DIR:/certs:ro" "$forwarded_proxy_image" >/dev/null
for attempt in {1..10}; do
  if [[ $(trusted 2>/dev/null) == '{"status":"ok"}' ]]; then break; fi
  [[ $attempt != 10 ]] || fail 'Company proxy'
  sleep 1
done
check_logs

{
  echo '### Server images and memory when idle'
  echo '```'
  docker image ls --format '{{.Repository}}:{{.Tag}}  {{.Size}}' | grep -E 'zentra-|supabase/|caddy'
  compose ps -q | xargs docker stats --no-stream --format '{{.Name}}  {{.MemUsage}}'
  echo '```'
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
echo 'The server set starts and answers.'
