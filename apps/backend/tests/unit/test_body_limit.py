"""Every route has a limit on the size of a request body."""

import asyncio
import json
import re
from types import SimpleNamespace

import pytest

from policydesk_api.core.config import get_settings
from policydesk_api.main import app
from policydesk_api.services import maintenance

MB = 1024 * 1024
DEFAULT = 2 * MB
WEBHOOK_LIMIT = 25 * MB
PREFIX = "/api/v1"
POLICIES = f"{PREFIX}/policies"
SIGN_IN = f"{PREFIX}/auth/sign-in"
WEBHOOK = f"{PREFIX}/integrations/github/webhook"
TOO_LARGE = {"detail": "This request is too large."}
CHUNKED = {"transfer-encoding": "chunked"}


@pytest.fixture(autouse=True)
def no_maintenance(monkeypatch):
    monkeypatch.setattr(maintenance, "current_state", lambda: SimpleNamespace(enabled=False))


def send_request(
    method: str,
    path: str,
    headers: dict[str, str] | None = None,
    body: bytes = b"",
    *,
    chunk_bytes: int = MB,
    root_path: str = "",
) -> SimpleNamespace:
    """Call the app with `body` in chunks. `read` is how many bytes the app asked for."""
    chunks = [body[i : i + chunk_bytes] for i in range(0, len(body), chunk_bytes)] or [b""]
    result = SimpleNamespace(status=None, headers={}, body=b"", read=0)
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": root_path + path,
        "raw_path": (root_path + path).encode(),
        "root_path": root_path,
        "query_string": b"",
        "server": ("test", 80),
        "client": ("test", 1),
        "headers": [
            (b"content-type", b"application/json"),
            *((key.encode(), value.encode()) for key, value in (headers or {}).items()),
        ],
    }

    async def receive():
        if not chunks:
            return {"type": "http.disconnect"}
        chunk = chunks.pop(0)
        result.read += len(chunk)
        return {"type": "http.request", "body": chunk, "more_body": bool(chunks)}

    async def send(message):
        if message["type"] == "http.response.start":
            result.status = message["status"]
            result.headers = {k.decode(): v.decode() for k, v in message["headers"]}
        else:
            result.body += message.get("body", b"")

    asyncio.run(app(scope, receive, send))
    return result


def declared(size: int) -> dict[str, str]:
    return {"content-length": str(size)}


@pytest.mark.parametrize(
    "method,path",
    [
        ("POST", POLICIES),
        ("POST", SIGN_IN),
        ("PATCH", f"{PREFIX}/auth/me"),
        ("GET", f"{PREFIX}/health"),
        ("DELETE", f"{PREFIX}/me/avatar"),
        ("POST", "/no/such/route"),
    ],
)
def test_a_declared_length_over_the_limit_is_refused_before_anything_is_read(method, path):
    response = send_request(method, path, declared(DEFAULT + 1), b"0" * (3 * MB))

    assert (response.status, response.read) == (413, 0)
    assert json.loads(response.body) == TOO_LARGE


@pytest.mark.parametrize("path", [POLICIES, SIGN_IN])
def test_a_body_without_a_length_stops_being_read_at_the_limit(path):
    response = send_request("POST", path, CHUNKED, b"0" * (50 * MB))

    assert response.status == 413
    assert response.read <= DEFAULT + MB
    assert json.loads(response.body) == TOO_LARGE


def test_a_body_exactly_at_the_limit_is_read_whole():
    response = send_request("POST", POLICIES, CHUNKED, b"0" * DEFAULT)

    assert response.status != 413
    assert response.read == DEFAULT


def test_one_byte_over_the_limit_is_refused():
    assert send_request("POST", POLICIES, CHUNKED, b"0" * (DEFAULT + 1)).status == 413


def test_the_longest_merge_message_still_reaches_the_route():
    """The largest body the validation limits allow: every character written as two escapes."""
    body = json.dumps({"headSha": "a" * 64, "title": "😀" * 256, "message": "😀" * 65_000})
    assert 700_000 < len(body) < DEFAULT
    path = f"{PREFIX}/review-requests/aaaaaaaa-0000-4000-8000-000000000001/merge"

    response = send_request("POST", path, declared(len(body)), body.encode())

    assert response.status == 401  # read whole, then refused only for want of a sign-in


@pytest.mark.parametrize("headers", [declared(DEFAULT + 1), CHUNKED])
def test_the_web_client_can_read_the_refusal(headers):
    origin = get_settings().cors_origins[0]

    response = send_request("POST", POLICIES, {**headers, "origin": origin}, b"0" * (3 * MB))

    assert response.status == 413
    assert response.headers["access-control-allow-origin"] == origin
    assert response.headers["content-type"] == "application/json"
    assert response.headers["x-request-id"]
    # Closing the connection is what keeps the server from reading the rest of the body.
    assert response.headers["connection"] == "close"


@pytest.mark.parametrize("headers", [declared(25_000_000), CHUNKED])
def test_the_largest_github_webhook_is_read_whole(headers):
    response = send_request("POST", WEBHOOK, headers, b"0" * 25_000_000)

    assert response.status == 401  # the signature check, which needs the whole body
    assert response.read == 25_000_000


def test_a_webhook_over_its_limit_is_refused():
    refused = send_request("POST", WEBHOOK, declared(WEBHOOK_LIMIT + 1), b"0")
    assert (refused.status, refused.read) == (413, 0)

    stopped = send_request("POST", WEBHOOK, CHUNKED, b"0" * (60 * MB))
    assert stopped.status == 413
    assert stopped.read <= WEBHOOK_LIMIT + MB


def test_the_limit_of_a_route_holds_under_a_root_path():
    response = send_request("POST", WEBHOOK, declared(3 * MB), b"0" * (3 * MB), root_path="/zentra")

    assert response.status == 401


def test_every_route_with_its_own_limit_exists():
    """A renamed route would otherwise fall back to the default without anyone noticing."""
    from policydesk_api.core.body_limit import OWN_LIMITS

    posts = [
        re.sub(r"\{[^}]+\}", "x", path.removeprefix(PREFIX))
        for path, operations in app.openapi()["paths"].items()
        if "post" in operations
    ]
    for pattern, _limit, _detail in OWN_LIMITS:
        assert [path for path in posts if pattern.fullmatch(path)], pattern.pattern
