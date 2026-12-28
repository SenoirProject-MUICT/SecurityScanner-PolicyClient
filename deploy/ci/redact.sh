# shellcheck shell=bash
# Sourced by install.sh. Removes every value of a secrets file, and any setup code, from its input.
redact_server_secrets() {
  local rules
  rules=$(awk -F= '$1!="ZENTRA_FORMAT" && NF>1 && $2!="" {v=$2; gsub(/\./, "[.]", v); print "s|" v "|[secret]|g"}' "$1") &&
    [[ -n $rules ]] || { echo 'Logs hidden: the secrets could not be read.' >&2; return 1; }
  sed -E -f <(printf '%s\n' "$rules" 's/[A-Z2-9]{4}(-[A-Z2-9]{4}){3}/[code]/g')
}
