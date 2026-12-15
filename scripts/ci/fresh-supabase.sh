#!/usr/bin/env bash
# Start a throwaway local Supabase and prove every migration applies to an empty database.
#   --check  stop and delete it again afterwards (the database:migrations-check target)
# Without --check it stays up, and in GitHub Actions the tests are pointed at it.
# It has its own project id and ports, so the developer's "policies-client" is never touched.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
supabase="$ROOT/apps/backend/node_modules/.bin/supabase"
project="pd-fresh-$(printf '%s' "$ROOT" | git hash-object --stdin | cut -c1-6)"
workdir="$(mktemp -d)/$project"
ports=${FRESH_SUPABASE_PORT_PREFIX:-563}

mkdir -p "$workdir/supabase"
cp -R "$ROOT/apps/backend/supabase/migrations" "$workdir/supabase/"
sed -e "s/\"policies-client\"/\"$project\"/" -e "s/543\([0-9][0-9]\)/$ports\1/" "$ROOT/apps/backend/supabase/config.toml" > "$workdir/supabase/config.toml"
grep -q "\"$project\"" "$workdir/supabase/config.toml"
# Realtime is unused. Storage is not: the app stores avatars and workspace banners in it.
printf '\n[realtime]\nenabled = false\n' >> "$workdir/supabase/config.toml"

if [[ "${1:-}" == "--check" ]]; then trap '"$supabase" --workdir "$workdir" stop --no-backup' EXIT; fi

# Postgres, Auth, Storage and the REST gateway are used. "start" fails if a migration does not apply.
# Only these services start, so only their images are pulled. The registries (Docker Hub, public ECR) refuse
# anonymous pulls now and then with "toomanyrequests: Rate exceeded"; layers that did arrive are kept, so
# trying again a little later works. Any other failure (a migration that does not apply) stops at once.
log="$workdir/start.log"
for attempt in 1 2 3 4; do
  if "$supabase" --workdir "$workdir" start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor 2>&1 | tee "$log"; then break; fi
  if [[ $attempt == 4 ]] || ! grep -qiE 'toomanyrequests|rate exceeded|429 too many' "$log"; then exit 1; fi
  echo "::warning::Registry rate limit while pulling images (attempt $attempt of 4); retrying in $((attempt * 20))s"
  "$supabase" --workdir "$workdir" stop --no-backup >/dev/null 2>&1 || true
  sleep $((attempt * 20))
done

expected=$(find "$workdir/supabase/migrations" -name '*.sql' | wc -l | tr -d ' ')
applied=$(docker exec "supabase_db_$project" psql -U postgres -tAc 'select count(*) from supabase_migrations.schema_migrations')
echo "Applied $applied of $expected migrations."
[[ "$applied" == "$expected" ]] || { echo "::error::Some files in supabase/migrations were not applied. Check their names."; exit 1; }

if [[ "${1:-}" != "--check" && -n "${GITHUB_ENV:-}" ]]; then echo "VERIFY_SUPABASE_WORKDIR=$workdir" >> "$GITHUB_ENV"; fi
