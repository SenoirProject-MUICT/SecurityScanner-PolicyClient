#!/usr/bin/env bash
# Waits for Auth and Storage to create their tables, applies the migrations, reloads REST.
# The password stays in PGPASSWORD: never in an address, an argument or the log.
set -euo pipefail
export PGHOST=db PGUSER=postgres PGDATABASE=postgres
export HOME=/tmp/home SUPABASE_TELEMETRY_DISABLED=1
: "${PGPASSWORD:?required}"

query() { psql -XqAt -v ON_ERROR_STOP=1 -c "$1"; }
ready="select to_regclass('auth.users') is not null and to_regclass('storage.buckets') is not null"
for attempt in $(seq 1 60); do
  [[ $(query "$ready" || true) == t ]] && break
  [[ $attempt == 60 ]] && { echo 'Auth and Storage did not create their tables.' >&2; exit 1; }
  sleep 2
done

# The CLI writes beside its settings file, and the image is read-only.
mkdir -p "$HOME" /tmp/work
cp -R /srv/supabase /tmp/work/
supabase --workdir /tmp/work db push --db-url 'postgresql://postgres@db:5432/postgres?sslmode=disable' --yes
query "notify pgrst, 'reload schema'"
echo 'Migrations applied.'
