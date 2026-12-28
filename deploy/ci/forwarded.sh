# Sourced by stack.sh. Runs the built web image in front of a stand-in API that answers with the
# X-Forwarded-For it was given: once behind a proxy that appends to that header, once reached directly.
forwarded_net="$COMPOSE_PROJECT_NAME-forwarded"
forwarded_web_image=zentra-web:dev
forwarded_python_image=zentra-api:dev
# The local tag of the pinned image: a loaded image does not keep its registry digest.
forwarded_proxy_image=$(sed -n 's/^ *image: \(docker\.io\/library\/caddy:[^@]*\)@sha256:.*$/\1/p' deploy/compose.yml)

remove_forwarded_check() {
  docker rm --force "$forwarded_net-api" "$forwarded_net-web" "$forwarded_net-proxy" >/dev/null 2>&1 || true
  docker network rm "$forwarded_net" >/dev/null 2>&1 || true
}

# Asks as a visitor at 172.31.250.20 who sends a made-up address; prints what the API was given.
ask_as_visitor() {
  docker run --rm --network "$forwarded_net" --ip 172.31.250.20 "$forwarded_python_image" python -c '
import sys, time, urllib.request
request = urllib.request.Request(sys.argv[1], headers={"X-Forwarded-For": "6.6.6.6"})
for attempt in range(20):
    try:
        print(urllib.request.urlopen(request, timeout=3).read().decode())
        break
    except OSError:
        time.sleep(1)
else:
    sys.exit("no answer")
' "$1"
}

start_forwarded_web() {
  docker rm --force "$forwarded_net-web" >/dev/null 2>&1 || true
  docker run -d --name "$forwarded_net-web" --network "$forwarded_net" --network-alias web \
    --env ZENTRA_SITE_ADDRESS=:8080 "$@" "$forwarded_web_image" >/dev/null
}

check_forwarded_address() {
  local seen
  docker network create --internal --subnet 172.31.250.0/24 "$forwarded_net" >/dev/null
  docker run -d --name "$forwarded_net-api" --network "$forwarded_net" --network-alias api "$forwarded_python_image" python -c '
from http.server import BaseHTTPRequestHandler, HTTPServer
class Echo(BaseHTTPRequestHandler):
    def do_GET(self):
        body = "|".join(self.headers.get_all("X-Forwarded-For") or []).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
HTTPServer(("0.0.0.0", 8000), Echo).serve_forever()
' >/dev/null
  # The company's proxy: it keeps what the visitor sent and appends the address it saw.
  docker run -d --name "$forwarded_net-proxy" --network "$forwarded_net" --ip 172.31.250.10 --network-alias proxy \
    "$forwarded_proxy_image" sh -c 'printf "{\n admin off\n servers {\n  trusted_proxies static 172.31.250.0/24\n }\n}\n:8081 {\n reverse_proxy web:8080\n}\n" >/tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile --adapter caddyfile' >/dev/null

  start_forwarded_web --env ZENTRA_CONNECTION=proxy --env ZENTRA_TRUSTED_PROXY=172.31.250.10/32
  seen=$(ask_as_visitor http://proxy:8081/api/v1/x)
  [[ $seen == 172.31.250.20 ]] || fail "Behind the proxy the API was given '$seen'"

  start_forwarded_web --env ZENTRA_CONNECTION=http
  seen=$(ask_as_visitor http://web:8080/api/v1/x)
  [[ $seen == 172.31.250.20 ]] || fail "Reached directly the API was given '$seen'"
  remove_forwarded_check
}
