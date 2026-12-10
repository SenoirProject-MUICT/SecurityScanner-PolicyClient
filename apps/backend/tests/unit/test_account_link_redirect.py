"""GitHub's redirect back from an account link must only ever lead to the configured app."""

from urllib.parse import parse_qs, urlsplit

import pytest
import time_machine
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.services.github_accounts import PURPOSE
from policydesk_api.services.state_tokens import sign_state
from tests.unit.conftest import SECRET

BASE = "https://app.example.test/desk"
PATH = "/desk/w-1/repositories/r-1/q-1"
START = 1_800_000_000
HOSTILE = [
    "//evil.com",
    "\\\\evil.com",
    "/\\evil.com",
    "@evil.com",
    "https://evil.com",
    "x&github_link_state=forged#@evil.com",
    "x\r\nLocation: https://evil.com",
    "../../evil.com",
]


@pytest.fixture(autouse=True)
def _settings(settings_env):
    # The trailing slash is deliberate: it must not turn into "//" in the redirect.
    settings_env(github_app_client_secret=SECRET, app_base_url=f"{BASE}/")


def signed(workspace: str = "w-1", path: str = "repositories/r-1/q-1") -> str:
    return sign_state({"w": workspace, "u": "u-1", "p": path}, SECRET, PURPOSE)


def callback(**params: str):
    with TestClient(app) as client:
        response = client.get(
            "/api/v1/integrations/github/callback", params=params, follow_redirects=False
        )
    assert response.status_code == 302
    return urlsplit(response.headers["location"]), response.headers["location"]


def assert_on_app(url, location: str) -> None:
    assert location.startswith(f"{BASE}/")
    assert (url.scheme, url.netloc, url.fragment) == ("https", "app.example.test", "")
    assert not set("\\\r\n ") & set(location)


@pytest.mark.parametrize("code", ["abc123", *HOSTILE])
def test_the_code_only_travels_in_the_query(code):
    state = signed()

    url, location = callback(state=state, code=code)

    assert_on_app(url, location)
    assert url.path == PATH
    assert parse_qs(url.query) == {"github_link_code": [code], "github_link_state": [state]}


@pytest.mark.parametrize(
    ("params", "reason"),
    [
        ({"error": "access_denied"}, "cancelled"),
        ({"error": "//evil.com"}, "github_error"),
        ({}, "github_error"),
    ],
    ids=["cancelled", "other-error", "nothing"],
)
def test_a_failed_approval_returns_to_the_same_page(params, reason):
    url, location = callback(state=signed(), **params)

    assert_on_app(url, location)
    assert (url.path, parse_qs(url.query)) == (PATH, {"github_link_error": [reason]})


def test_an_expired_state_returns_without_the_code():
    with time_machine.travel(START, tick=False) as clock:
        state = signed()
        clock.shift(600)

        url, location = callback(state=state, code="//evil.com")

    assert_on_app(url, location)
    assert (url.path, parse_qs(url.query)) == (PATH, {"github_link_error": ["expired"]})


@pytest.mark.parametrize("hostile", HOSTILE)
def test_even_a_signed_path_cannot_leave_the_app(hostile):
    url, location = callback(state=signed(hostile, hostile), code="abc123")

    assert_on_app(url, location)


@pytest.mark.parametrize("state", ["", "not.base64!", "signed-by-someone-else", *HOSTILE])
def test_an_invalid_state_never_chooses_the_destination(state):
    if state == "signed-by-someone-else":
        state = sign_state({"w": "//evil.com", "u": "u-1", "p": "x"}, "other", PURPOSE)

    url, location = callback(state=state, code="//evil.com")

    # Not an account link, so the installation callback rejects it and returns to the app's home.
    assert_on_app(url, location)
    assert "evil" not in location
