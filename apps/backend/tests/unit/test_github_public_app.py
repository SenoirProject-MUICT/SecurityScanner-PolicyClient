"""The App is public: any account can install it, and only linked installations matter."""

from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.integrations import github as github_integration
from policydesk_api.main import app
from policydesk_api.services import (
    github_app_credentials,
    github_app_setup,
    github_app_visibility,
    github_health,
    github_webhooks,
    repository_connections,
)
from tests.unit.conftest import make_user
from tests.unit.test_github_app_setup import W_MAIN, W_OTHER, world  # noqa: F401
from tests.unit.test_github_webhooks import FakeDeliveryRepo

# --- always public ---


@pytest.mark.parametrize("options", [{}, {"target": "organization", "organization": "acme-co"}])
def test_every_manifest_asks_for_a_public_app(world, options):  # noqa: F811
    assert world.start(**options)["manifest"]["public"] is True


@pytest.mark.parametrize(
    "path, body",
    [
        ("/api/v1/integrations/github/app/manifest", {"workspaceId": W_MAIN, "public": False}),
        ("/api/v1/platform/github/app/manifest", {"public": False}),
    ],
)
def test_no_request_can_ask_for_a_private_app(monkeypatch, settings_env, path, body):
    from policydesk_api.api import dependencies

    settings_env()
    user = make_user("owner")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user)
    monkeypatch.setitem(app.dependency_overrides, dependencies.require_platform_owner, lambda: user)

    response = TestClient(app).post(path, json=body)

    assert response.status_code == 422, response.text


# --- who can install it ---


class Answers:
    def __init__(self, monkeypatch, answer) -> None:
        self.answer, self.urls, self.headers = answer, [], []
        monkeypatch.setattr(github_app_visibility.httpx, "get", self.get)
        github_app_visibility.clear()

    def get(self, url, headers=None, **_kwargs):
        self.urls.append(url)
        self.headers.append(headers or {})
        if isinstance(self.answer, Exception):
            raise self.answer
        return httpx.Response(self.answer, request=httpx.Request("GET", url))


@pytest.mark.parametrize(
    "answer, expected",
    [
        (200, "public"),
        (404, "private"),
        (403, "unknown"),
        (429, "unknown"),
        (401, "unknown"),
        (502, "unknown"),
        (httpx.ConnectError("down"), "unknown"),
        (httpx.ReadTimeout("slow"), "unknown"),
    ],
)
def test_visibility_reads_githubs_anonymous_answer(monkeypatch, answer, expected):
    github = Answers(monkeypatch, answer)

    assert github_app_visibility.check("policy-desk", "https://api.github.com") == expected
    assert github.urls == ["https://api.github.com/apps/policy-desk"]
    assert not any(key.lower() == "authorization" for key in github.headers[0])


def test_visibility_uses_the_configured_github_enterprise_address(monkeypatch):
    github = Answers(monkeypatch, 200)

    github_app_visibility.check("policy-desk", "https://github.acme.test/api/v3/")

    assert github.urls == ["https://github.acme.test/api/v3/apps/policy-desk"]


@pytest.mark.parametrize("answer", [200, 404, 429])
def test_visibility_is_cached(monkeypatch, answer):
    github = Answers(monkeypatch, answer)

    first = github_app_visibility.check("policy-desk", "https://api.github.com")
    assert github_app_visibility.check("policy-desk", "https://api.github.com") == first
    assert len(github.urls) == 1


def test_check_again_asks_github_again_but_not_in_a_tight_loop(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(github_app_visibility, "monotonic", lambda: now[0])
    github = Answers(monkeypatch, 404)
    api = "https://api.github.com"
    assert github_app_visibility.check("policy-desk", api) == "private"

    github.answer = 200
    assert github_app_visibility.check("policy-desk", api, refresh=True) == "private"
    now[0] += 11
    assert github_app_visibility.check("policy-desk", api, refresh=True) == "public"
    assert len(github.urls) == 2


@pytest.mark.parametrize("is_owner, forced", [(True, True), (False, False)])
def test_only_the_platform_owner_can_force_a_new_check(monkeypatch, settings_env, is_owner, forced):
    settings_env()
    seen = []
    monkeypatch.setattr(
        github_app_visibility,
        "check",
        lambda slug, api, refresh=False: seen.append(refresh) or "private",
    )
    monkeypatch.setattr(
        github_app_visibility,
        "get_github_app",
        lambda: SimpleNamespace(
            configured=True,
            api_url="https://api.github.com",
            settings=SimpleNamespace(github_app_slug="policy-desk"),
        ),
    )
    monkeypatch.setattr(
        github_app_visibility.platform_setup, "is_platform_owner", lambda _id: is_owner
    )
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: make_user("x"))

    response = TestClient(app).get("/api/v1/integrations/github/app/visibility?refresh=true")

    assert (response.status_code, response.json()) == (200, {"visibility": "private"})
    assert seen == [forced]


# --- what a workspace learns about the App's owner ---


def test_a_workspace_is_not_told_who_registered_the_platforms_app(world, monkeypatch):  # noqa: F811
    world.connect()
    world.store.row["workspace_id"] = None
    monkeypatch.setattr(github_app_setup.platform_setup, "is_platform_owner", lambda _id: False)

    status = github_app_setup.status(world.user("owner"), W_MAIN)

    assert (status["target"], status["appUrl"] is not None) == (None, True)


def test_another_workspace_is_not_told_who_registered_the_app(world):  # noqa: F811
    world.connect()

    status = github_app_setup.status(world.user("attacker"), W_OTHER)

    assert status["target"] is None


# --- a connection another worker made ---


def test_a_cached_unconfigured_app_is_read_again(monkeypatch, settings_env):
    settings_env()
    github_integration.get_github_app.cache_clear()
    stored = []
    monkeypatch.setattr(
        github_app_credentials, "load_stored_app", lambda: stored[0] if stored else None
    )
    monkeypatch.setattr(
        github_app_credentials,
        "apply_stored_app",
        lambda settings, row: settings.model_copy(update=row or {}),
    )
    assert not github_integration.get_github_app().configured

    # Another process stores the App: this one must not keep saying there is none.
    stored.append(
        {
            "github_app_id": "1",
            "github_app_slug": "s",
            "github_app_client_id": "c",
            "github_app_client_secret": "x",
            "github_app_private_key": "k",
        }
    )

    assert github_integration.get_github_app().configured
    github_integration.get_github_app.cache_clear()


# --- server health no longer depends on who installed the App ---


class HealthyApp:
    configured = True
    web_url = "https://github.com"
    settings = SimpleNamespace(github_app_slug="policy-desk")

    def get_app_info(self):
        return SimpleNamespace(
            settings_url="https://github.com/settings/apps/policy-desk/permissions"
        )

    def list_app_installations(self):
        raise AssertionError("health must not page through every account that installed the App")


@pytest.fixture
def stored_app(monkeypatch):
    stored = SimpleNamespace(
        name="Policy Desk",
        slug="policy-desk",
        html_url="https://github.com/apps/policy-desk",
        created_at="2026-12-22T00:00:00+00:00",
        target_login="ada",
        target_type="personal",
    )
    monkeypatch.setattr(github_health, "_cache", None)
    monkeypatch.setattr(github_health, "get_github_app", HealthyApp)
    monkeypatch.setattr(github_app_credentials, "load_stored_app", lambda: stored)


def test_a_new_app_nobody_has_installed_is_connected_not_removed(monkeypatch, stored_app):
    def no_sync_totals(*_args):
        raise AssertionError("the platform page reads no workspace sync totals")

    monkeypatch.setattr(github_health.administration, "rpc", no_sync_totals)

    details = github_health.details()

    assert (details["connected"], details["checkError"]) == (True, None)
    assert "installation" not in details and "sync" not in details
    assert details["target"] == {"login": "ada", "type": "User"}


def test_public_health_reports_failing_syncs_without_listing_installations(monkeypatch, stored_app):
    monkeypatch.setattr(github_health.administration, "rpc", lambda *_: {"failing": 2})

    assert github_health.public_health().state == "degraded"


# --- strangers can install a public App ---


@pytest.mark.parametrize(
    "event, action",
    [
        ("installation", "deleted"),
        ("installation_repositories", "added"),
        ("pull_request", "opened"),
        ("push", None),
        ("status", None),
        ("check_run", "created"),
        ("workflow_run", "completed"),
    ],
)
def test_an_unlinked_installation_costs_one_lookup_and_stores_nothing(monkeypatch, event, action):
    repo = FakeDeliveryRepo()
    lookups = []
    repo.get_connection_by_installation = lambda _admin, i: lookups.append(i)
    monkeypatch.setattr(github_webhooks, "get_admin_client", object)
    monkeypatch.setattr(github_webhooks, "repository", repo)

    status, delivery = github_webhooks.record_delivery(
        "guid", event, {"action": action, "installation": {"id": 999}}
    )

    assert (status, delivery, repo.rows, lookups) == ("ignored", None, {}, [999])


def test_asking_whether_the_app_is_installed_anywhere_reads_one_installation(monkeypatch):
    asked = []

    class Public:
        configured = True
        settings = SimpleNamespace(github_app_client_secret="s")

        def has_installations(self):
            asked.append(True)
            return True

        def authorize_url(self, state):
            return "https://github.test/authorize"

    monkeypatch.setattr(repository_connections, "get_github_app", Public)
    monkeypatch.setattr(
        repository_connections, "require_github_connection_manager", lambda *a: None
    )

    result = repository_connections.github_install_url(make_user(), W_MAIN)

    assert (result["url"], asked) == ("https://github.test/authorize", [True])
