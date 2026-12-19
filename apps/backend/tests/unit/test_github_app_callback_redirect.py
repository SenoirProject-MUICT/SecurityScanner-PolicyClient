"""The GitHub App setup callback may only ever redirect to the configured app or to GitHub's web address.

The service answers with a small typed outcome and the route builds the address from the two trusted bases,
so nothing from the request (or from a forged outcome) can reach the scheme or host.
"""

from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.services import github_app_setup as setup
from policydesk_api.services.github_app_setup import REASONS, SetupOutcome
from tests.unit.conftest import SECRET

APP = "https://app.example.test/desk"
GITHUB = "https://github.com"
HOSTILE = [
    "//evil.com",
    "https://evil.com",
    "\\\\evil.com",
    "/\\evil.com",
    "@evil.com",
    "%2F%2Fevil.com",
    "%5C%5Cevil.com",
    "x\r\nLocation: https://evil.com",
    "../../evil.com",
    "ws/../../evil.com",
    "ws。evil.com",
    "ws∕∕evil.com",
]


@pytest.fixture(autouse=True)
def _settings(settings_env):
    settings_env(github_app_client_secret=SECRET, app_base_url=f"{APP}/")


def call(monkeypatch, outcome: SetupOutcome | None = None, **params: str) -> str:
    if outcome is not None:
        monkeypatch.setattr(setup, "complete", lambda *_: outcome)
    with TestClient(app) as client:
        response = client.get(
            "/api/v1/integrations/github/app/callback", params=params, follow_redirects=False
        )
    assert response.status_code == 302
    return response.headers["location"]


def assert_trusted(location: str) -> None:
    assert "\r" not in location and "\n" not in location and "\\" not in location
    parts = urlsplit(location)
    assert (parts.scheme, parts.netloc) in {("https", "app.example.test"), ("https", "github.com")}
    assert parts.username is None and parts.fragment == ""
    if parts.netloc == "app.example.test":
        assert location.startswith(f"{APP}/") or location == APP
    else:
        assert location.startswith(f"{GITHUB}/apps/")


def test_an_installation_goes_to_github_with_the_state(monkeypatch):
    outcome = SetupOutcome("install", app_slug="policy-desk-abc", install_state="s.t")

    location = call(monkeypatch, outcome)

    assert location == f"{GITHUB}/apps/policy-desk-abc/installations/new?state=s.t"


@pytest.mark.parametrize("reason", sorted(REASONS))
def test_each_failure_reason_goes_to_the_workspace_integrations(monkeypatch, reason):
    location = call(monkeypatch, SetupOutcome("error", workspace_id="ws-1", reason=reason))

    parts = urlsplit(location)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == f"{APP}/ws-1/workspace-management"
    assert parse_qs(parts.query) == {
        "section": ["integrations"],
        "github_app": ["error"],
        "reason": [reason],
    }


def test_a_failure_without_a_workspace_goes_to_the_app_home(monkeypatch):
    location = call(monkeypatch, SetupOutcome("error", reason="invalid_state"))

    assert location == f"{APP}/?settings=about&github_app=error&reason=invalid_state"


@pytest.mark.parametrize("hostile", HOSTILE)
def test_a_forged_workspace_id_never_changes_where_the_redirect_goes(monkeypatch, hostile):
    location = call(
        monkeypatch, SetupOutcome("error", workspace_id=hostile, reason="invalid_state")
    )

    assert_trusted(location)
    assert "evil" not in urlsplit(location).path


@pytest.mark.parametrize("hostile", HOSTILE)
def test_a_forged_reason_is_replaced_by_a_known_one(monkeypatch, hostile):
    location = call(monkeypatch, SetupOutcome("error", workspace_id="ws-1", reason=hostile))

    assert_trusted(location)
    assert parse_qs(urlsplit(location).query)["reason"] == ["github_error"]


@pytest.mark.parametrize("hostile", HOSTILE)
def test_a_forged_slug_or_state_stays_on_github(monkeypatch, hostile):
    location = call(monkeypatch, SetupOutcome("install", app_slug=hostile, install_state=hostile))

    assert_trusted(location)
    assert urlsplit(location).netloc == "github.com"


def test_an_install_outcome_missing_its_parts_falls_back_to_the_app_home(monkeypatch):
    assert (
        call(monkeypatch, SetupOutcome("install"))
        == f"{APP}/?settings=about&github_app=error&reason=github_error"
    )


@pytest.mark.parametrize("hostile", HOSTILE)
def test_hostile_request_parameters_end_on_the_app_home(hostile):
    # The real service: a state that was never signed is refused, whatever else the request carries.
    with TestClient(app) as client:
        response = client.get(
            "/api/v1/integrations/github/app/callback",
            params={"code": hostile, "state": hostile, "error": hostile},
            follow_redirects=False,
        )

    assert response.status_code == 302
    location = response.headers["location"]
    assert_trusted(location)
    assert location.startswith(f"{APP}/?settings=about&github_app=error&reason=")
