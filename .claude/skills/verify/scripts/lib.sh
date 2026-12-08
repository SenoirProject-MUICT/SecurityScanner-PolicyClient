# Shared by up.sh, down.sh and doctor.sh.
# Use the Supabase CLI on PATH, or fetch one with npx when it is not installed.
if ! command -v supabase >/dev/null 2>&1; then
  supabase() { npx -y supabase@3 "$@"; }
fi
