# Sourced by stack.sh, which provides compose() and $tmp.
# Usage: logs_hold_no_secret VARIABLE... A log that cannot be read, or is empty, proves nothing.
logs_hold_no_secret() {
  local key
  compose logs --no-color >"$tmp/all.log" || { echo 'The logs could not be read' >&2; return 1; }
  [[ -s $tmp/all.log ]] || { echo 'The logs are empty' >&2; return 1; }
  for key in "$@"; do
    ! grep -qF -- "${!key}" "$tmp/all.log" || { echo "A log holds $key" >&2; return 1; }
  done
}
