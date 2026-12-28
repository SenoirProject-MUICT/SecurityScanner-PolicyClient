#!/usr/bin/env bash
# For a disposable Linux Actions runner only. Neither stack uses the developer project.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux ]] || exit 1
umask 077
tmp=$(mktemp -d)
cli="$PWD/apps/backend/node_modules/.bin/supabase"
export SUPABASE_TELEMETRY_DISABLED=1 COMPOSE_PROJECT_NAME="zentra-parity-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
# shellcheck source=deploy/ci/env.sh
source deploy/ci/env.sh

compose() { docker compose -f deploy/compose.yml "$@"; }
cleanup() {
  compose down --volumes >/dev/null 2>&1 || true
  if [[ ${PARITY_CLI_PROJECT:-} =~ ^pd-fresh-[a-f0-9]{6}$ ]]; then
    "$cli" --workdir "$workdir" stop --no-backup >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

echo 'Starting a fresh CLI reference'
# The CLI prints development credentials at startup. Keep them off stdout.
GITHUB_ENV="$tmp/env" scripts/ci/fresh-supabase.sh >"$tmp/reference.log" 2>&1 || {
  echo '::error::CLI reference startup or migration failed'
  exit 1
}
workdir=$(sed -n 's/^VERIFY_SUPABASE_WORKDIR=//p' "$tmp/env")
PARITY_CLI_PROJECT=$(basename "$workdir")
[[ $PARITY_CLI_PROJECT =~ ^pd-fresh-[a-f0-9]{6}$ ]]
export PARITY_CLI_PROJECT

echo 'Starting server database, Auth and Storage'
compose up -d --wait --wait-timeout 150 db auth storage
psql() { compose exec -T db psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d postgres -c "$1"; }
[[ $(psql "select to_regclass('auth.users') is not null and to_regclass('storage.buckets') is not null") == t ]]

# Reach the private bridge directly from the runner. No published database port.
ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$(compose ps -q db)")
[[ $ip =~ ^[0-9]+(\.[0-9]+){3}$ ]]
echo 'Applying server migrations'
"$cli" --workdir "$workdir" db push "--remote=postgresql://postgres:$DB_PASSWORD@$ip/postgres" --yes >"$tmp/push.log" 2>&1 || {
  echo '::error::Server migration failed'
  exit 1
}
[[ $(psql 'select count(*) from supabase_migrations.schema_migrations') -eq $(find "$workdir/supabase/migrations" -name '*.sql' | wc -l) ]]
compose up -d --wait rest
psql "notify pgrst, 'reload schema'"
pnpm exec playwright test --config deploy/ci/playwright.config.ts database.rights.spec.ts
