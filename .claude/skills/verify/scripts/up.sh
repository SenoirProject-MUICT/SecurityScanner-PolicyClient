#!/usr/bin/env bash
# Start an isolated Policy Desk stack for verification: local Supabase (Docker),
# FastAPI on $VERIFY_API_PORT, Vite in production mode on $VERIFY_WEB_PORT.
# Never touches the hosted Supabase in apps/backend/.env: every Supabase setting is overridden by env vars.
# VERIFY_GITHUB picks what the API treats as GitHub:
#   fake (default)  a local fake on $VERIFY_GITHUB_PORT, so Repositories can be driven without credentials
#   off             no GitHub App configured
#   manifest        the fake, but no App configured yet: connect it from inside the app (App-manifest flow)
#   live            the real GitHub App from apps/backend/.env (still with the local database)
# VERIFY_SETUP picks the first-run state: done (default; a verify-only account is the Platform owner, so
#   the app opens normally) or fresh (no owner: the app shows only the setup wizard; harness/platform-setup.mjs
#   sets a known setup code).
# VERIFY_WEB_SERVER=preview serves a production build instead of the dev server (the e2e tests use it).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../../../.." && pwd)
RUN="$ROOT/.verify/run"
API_PORT=${VERIFY_API_PORT:-8100}
WEB_PORT=${VERIFY_WEB_PORT:-5273}
WEB_ORIGIN="http://127.0.0.1:$WEB_PORT"
GITHUB_MODE=${VERIFY_GITHUB:-fake}
GITHUB_PORT=${VERIFY_GITHUB_PORT:-8200}
WEB_SERVER=${VERIFY_WEB_SERVER:-dev}
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
case "$GITHUB_MODE" in fake|manifest|off|live) ;; *) echo "VERIFY_GITHUB must be fake, manifest, off or live." >&2; exit 1 ;; esac
SETUP_MODE=${VERIFY_SETUP:-done}
case "$SETUP_MODE" in done|fresh) ;; *) echo "VERIFY_SETUP must be done or fresh." >&2; exit 1 ;; esac

if [[ -f "$RUN/api.pid" || -f "$RUN/web.pid" ]]; then
  echo "A verify stack is already recorded in $RUN. Run doctor.sh, or down.sh first." >&2
  exit 1
fi
ports=("$API_PORT" "$WEB_PORT")
[[ "$GITHUB_MODE" == fake || "$GITHUB_MODE" == manifest ]] && ports+=("$GITHUB_PORT")
for port in "${ports[@]}"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use by something this script did not start. Set VERIFY_API_PORT / VERIFY_WEB_PORT / VERIFY_GITHUB_PORT." >&2
    exit 1
  fi
done
mkdir -p "$RUN" "$ROOT/.verify/evidence"

echo "$SUPABASE_WORKDIR" >"$RUN/supabase-workdir"
cd "$ROOT/apps/backend"
if ! supabase --workdir "$SUPABASE_WORKDIR" status >/dev/null 2>&1; then
  echo "Starting local Supabase (applies supabase/migrations on first start)…"
  # The app uses Postgres, Auth, Storage (avatars and workspace banners) and the REST gateway;
  # skipping the rest saves several GB of images.
  supabase --workdir "$SUPABASE_WORKDIR" start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
  touch "$RUN/started-supabase"
fi
if [[ "${1:-}" == "--reset" ]]; then
  echo "Resetting local database and re-applying migrations…"
  supabase --workdir "$SUPABASE_WORKDIR" db reset --local
fi
eval "$(supabase --workdir "$SUPABASE_WORKDIR" status -o env | sed -n 's/^\([A-Z_]*\)=/SB_\1=/p')"
: "${SB_API_URL:?supabase status did not report API_URL}"
# Never on the developer's own "policies-client": its Platform owner is a real person's choice.
if [[ "$SUPABASE_DB_CONTAINER" == supabase_db_policies-client ]]; then
  echo "Leaving first-run setup as it is: this is the developer's own policies-client database."
else
  SB_API_URL="$SB_API_URL" SB_SERVICE_ROLE_KEY="$SB_SERVICE_ROLE_KEY" node "$ROOT/.claude/skills/verify/harness/platform-setup.mjs" "$SETUP_MODE"
fi

# Env vars beat apps/backend/.env, so set every GitHub setting unless the run asked for the real App.
github_env=()
if [[ "$GITHUB_MODE" == off ]]; then
  for name in APP_ID APP_SLUG APP_CLIENT_ID APP_CLIENT_SECRET APP_PRIVATE_KEY WEBHOOK_SECRET; do github_env+=("POLICYDESK_GITHUB_$name="); done
  github_env+=("POLICYDESK_GITHUB_API_URL=https://api.github.com")
elif [[ "$GITHUB_MODE" == fake || "$GITHUB_MODE" == manifest ]]; then
  fake="$ROOT/.claude/skills/verify/harness/fake-github.mjs"
  FAKE_GITHUB_KEY_FILE="$RUN/fake-github.pem" node "$fake" --generate-key
  FAKE_GITHUB_KEY_FILE="$RUN/fake-github.pem" FAKE_GITHUB_PORT="$GITHUB_PORT" \
  FAKE_GITHUB_POLICYDESK_API="http://127.0.0.1:$API_PORT/api/v1" \
    nohup node "$fake" >"$RUN/github.log" 2>&1 &
  echo $! >"$RUN/github.pid"
  # These match the constants in fake-github.mjs. In manifest mode they are left blank: the app creates the App.
  github_env=(
    POLICYDESK_GITHUB_APP_ID=424242
    POLICYDESK_GITHUB_APP_SLUG=policy-desk-verify
    POLICYDESK_GITHUB_APP_CLIENT_ID=Iv1.fakeverify
    POLICYDESK_GITHUB_APP_CLIENT_SECRET=fake-verify-client-secret
    "POLICYDESK_GITHUB_APP_PRIVATE_KEY=$(cat "$RUN/fake-github.pem")"
    POLICYDESK_GITHUB_WEBHOOK_SECRET=fake-verify-webhook-secret
    "POLICYDESK_GITHUB_API_URL=http://127.0.0.1:$GITHUB_PORT/api/v3"
  )
  if [[ "$GITHUB_MODE" == manifest ]]; then
    github_env=("POLICYDESK_GITHUB_API_URL=http://127.0.0.1:$GITHUB_PORT/api/v3")
    for name in APP_ID APP_SLUG APP_CLIENT_ID APP_CLIENT_SECRET APP_PRIVATE_KEY; do github_env+=("POLICYDESK_GITHUB_$name="); done
    github_env+=("POLICYDESK_GITHUB_WEBHOOK_SECRET=")
  fi
fi

api_env=(
  ${github_env[@]+"${github_env[@]}"}
  "POLICYDESK_SUPABASE_URL=$SB_API_URL"
  "POLICYDESK_SUPABASE_ANON_KEY=$SB_ANON_KEY"
  "POLICYDESK_SUPABASE_SERVICE_ROLE_KEY=$SB_SERVICE_ROLE_KEY"
  "POLICYDESK_JOIN_CODE_ENCRYPTION_KEY=policydesk-verify-local-only"
  "POLICYDESK_CORS_ORIGINS=[\"$WEB_ORIGIN\"]"
  "POLICYDESK_APP_BASE_URL=$WEB_ORIGIN"
  "POLICYDESK_API_BASE_URL=http://127.0.0.1:$API_PORT"
)
# Saved so backend jobs can run against the same local stack: source it, then run from apps/backend.
(umask 077; printf 'export %q\n' "${api_env[@]}" >"$RUN/api.env")
(
  # shellcheck disable=SC1091
  source "$RUN/api.env"
  exec nohup .venv/bin/python -m uvicorn policydesk_api.main:app --app-dir src --host 127.0.0.1 --port "$API_PORT"
) >"$RUN/api.log" 2>&1 &
echo $! >"$RUN/api.pid"

cd "$ROOT/apps/client"
export VITE_DATA_MODE=production
export VITE_API_BASE_URL="http://127.0.0.1:$API_PORT/api/v1"
web_args=()
if [[ "$WEB_SERVER" == preview ]]; then
  node_modules/.bin/vite build --outDir "$RUN/web" --emptyOutDir --logLevel warn >"$RUN/web.log" 2>&1
  web_args=(preview --outDir "$RUN/web")
fi
nohup node_modules/.bin/vite ${web_args[@]+"${web_args[@]}"} --host 127.0.0.1 --port "$WEB_PORT" --strictPort >>"$RUN/web.log" 2>&1 &
echo $! >"$RUN/web.pid"

cat >"$RUN/env" <<EOF
VERIFY_API_URL=http://127.0.0.1:$API_PORT/api/v1
VERIFY_WEB_URL=$WEB_ORIGIN
VERIFY_SUPABASE_URL=$SB_API_URL
VERIFY_DB_CONTAINER=$SUPABASE_DB_CONTAINER
VERIFY_GITHUB=$GITHUB_MODE
VERIFY_SETUP=$SETUP_MODE
VERIFY_WEB_SERVER=$WEB_SERVER
VERIFY_GITHUB_URL=http://127.0.0.1:$GITHUB_PORT
EOF

# Ready = usable: Supabase Auth is healthy, the API enforces auth, and Vite serves the app shell.
for _ in $(seq 1 60); do
  auth=$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $SB_ANON_KEY" "$SB_API_URL/auth/v1/health" || true)
  api=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$API_PORT/api/v1/auth/me" || true)
  web=$(curl -s -o /dev/null -w '%{http_code}' "$WEB_ORIGIN/login" || true)
  if [[ "$auth" == "200" && "$api" == "401" && "$web" == "200" ]]; then
    echo "READY api=http://127.0.0.1:$API_PORT web=$WEB_ORIGIN supabase=$SB_API_URL github=$GITHUB_MODE"
    exit 0
  fi
  sleep 1
done
echo "Stack did not become ready (auth=$auth api=$api web=$web). Logs: $RUN/api.log $RUN/web.log" >&2
exit 1
