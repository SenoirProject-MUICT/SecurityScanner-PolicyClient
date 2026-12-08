# Shared by up.sh, down.sh and doctor.sh.
# Use the Supabase CLI on PATH, or fetch one with npx when it is not installed.
if ! command -v supabase >/dev/null 2>&1; then
  supabase() { npx -y supabase@3 "$@"; }
fi

# Which local Supabase project to use. The default is the repository's own
# (project_id "policies-client"), which may hold the developer's data. Point
# VERIFY_SUPABASE_WORKDIR at a copy with another project_id and ports to stay clear of it.
SUPABASE_WORKDIR=${VERIFY_SUPABASE_WORKDIR:-$ROOT/apps/backend}
if [[ -f "$ROOT/.verify/run/supabase-workdir" ]]; then SUPABASE_WORKDIR=$(cat "$ROOT/.verify/run/supabase-workdir"); fi
SUPABASE_DB_CONTAINER=supabase_db_$(sed -n 's/^project_id *= *"\(.*\)"/\1/p' "$SUPABASE_WORKDIR/supabase/config.toml")
