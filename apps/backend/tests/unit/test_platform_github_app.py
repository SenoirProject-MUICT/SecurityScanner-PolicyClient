"""Creating the GitHub App from the first-run wizard: the owner-only, workspace-less flavour of the
App-manifest flow. The workspace flow itself is covered by test_github_app_setup.py and must not change."""

import logging
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
import time_machine
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import github_app_setup as setup
from policydesk_api.services import platform_setup
from tests.unit.conftest import make_user
from tests.unit.test_github_app_setup import (
    APP_SECRETS,
    W_MAIN,
    W_OTHER,
    FakeStore,
    World,
    complete_url,
    no_secret_in,
)

MANIFEST = "/api/v1/platform/github/app/manifest"
OWNER = "platform-owner"


class PlatformStore(FakeStore):
    """The setup-state storage, keeping each state's origin like the real table's check constraint."""

    def insert_setup_state(self, admin, nonce, user_id, workspace_id, expires_at):
        self.states[nonce] = {"user": user_id, "workspace": workspace_id, "used": False}
        self.states[nonce]["origin"] = "workspace"

    def save_platform_app(self, admin, actor, expected_app, values):
        existing = self.get_credentials_row(admin)
        if (existing["app_id"] if existing else None) != expected_app:
            return False
        self.save_credentials_row(admin, values)
        return True

    def insert_platform_setup_state(self, admin, nonce, user_id, expires_at):
        self.states[nonce] = {"user": user_id, "workspace": None, "used": False, "origin": "setup"}

    def consume_setup_state(self, admin, nonce, user_id, workspace_id):
        found = self.states.get(nonce)
        if found and found["origin"] != "workspace":
            return False
        return super().consume_setup_state(admin, nonce, user_id, workspace_id)

    def consume_platform_setup_state(self, admin, nonce, user_id):
        found = self.states.get(nonce)
        if not found or found["used"] or found["origin"] != "setup" or found["user"] != user_id:
            return False
        found["used"] = True
        return True


@pytest.fixture
def world(monkeypatch, settings_env):
    world = World(monkeypatch, settings_env)
    world.store = PlatformStore()
    monkeypatch.setattr(setup, "repository", world.store)
    from policydesk_api.services import github_app_credentials as credentials

    monkeypatch.setattr(credentials, "repository", world.store)
    world.owner = OWNER
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda user_id: user_id == world.owner)
    world.status = lambda user_id: setup.status(world.user(user_id), W_MAIN)
    return world


def start(world, user_id=OWNER, **options):
    return setup.start_for_platform(
        world.user(user_id),
        options.get("target", "personal"),
        options.get("organization"),
    )


def result_of(url: str) -> str:
    parts = urlsplit(url)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == "https://app.test/setup/github", url
    return parse_qs(parts.query)["result"][0]


# --- starting ---


def test_the_platform_owner_starts_a_workspace_less_setup(world):
    result = start(world)

    assert result["postUrl"].startswith("https://github.com/settings/apps/new?state=")
    assert result["manifest"]["redirect_url"].endswith("/integrations/github/app/callback")
    assert "workspaceId" not in result and "w" not in result
    (state,) = world.store.states.values()
    assert (state["workspace"], state["origin"], state["user"]) == (None, "setup", OWNER)


def test_an_organization_target_is_validated_like_the_workspace_flow(world):
    assert (
        start(world, target="organization", organization="acme-co")["target"]["login"] == "acme-co"
    )
    with pytest.raises(Exception) as refused:
        start(world, target="organization", organization="-bad")
    assert refused.value.status_code == 422


def test_it_never_replaces_a_connected_app(world):
    assert result_of(complete_url(APP_SECRETS["code"], start(world)["state"], None)) == "connected"

    with pytest.raises(Exception) as refused:
        start(world)

    assert refused.value.status_code == 409
    assert refused.value.detail["reason"] == "already_connected"


def test_an_app_from_server_settings_cannot_be_replaced_either(world, monkeypatch):
    monkeypatch.setattr(setup, "_server_configured", lambda: True)

    with pytest.raises(Exception) as refused:
        start(world)

    assert refused.value.status_code == 409
    assert refused.value.detail["reason"] == "server_settings"


# --- completing ---


def test_the_callback_stores_the_app_with_no_workspace_and_returns_to_the_wizard(world, caplog):
    caplog.set_level(logging.DEBUG)
    begun = start(world)

    url = complete_url(APP_SECRETS["code"], begun["state"], None)

    assert result_of(url) == "connected"
    row = world.store.row
    assert (row["workspace_id"], row["connected_by"], row["slug"]) == (
        None,
        OWNER,
        "policy-desk-abc",
    )
    no_secret_in(row, url, begun, caplog=caplog)


def test_a_user_who_lost_ownership_while_on_github_stores_nothing(world):
    begun = start(world)
    world.owner = "someone-else"

    url = complete_url(APP_SECRETS["code"], begun["state"], None)

    assert result_of(url) == "not_owner"
    assert world.store.row is None
    assert world.github.conversions == []


@pytest.mark.parametrize(
    ("error", "expected"), [("access_denied", "cancelled"), ("server_error", "github_error")]
)
def test_a_refusal_on_github_comes_back_as_a_reason(world, error, expected):
    url = complete_url(None, start(world)["state"], error)

    assert result_of(url) == expected
    assert world.store.row is None


def test_a_wrong_github_answer_comes_back_as_github_error(world):
    world.github.status = 404

    assert result_of(complete_url("bad", start(world)["state"], None)) == "github_error"


def test_the_state_works_only_once(world):
    state = start(world)["state"]

    assert result_of(complete_url(APP_SECRETS["code"], state, None)) == "connected"
    assert result_of(complete_url(APP_SECRETS["code"], state, None)) == "github_error"


def test_an_app_connected_meanwhile_is_not_replaced(world):
    first, second = start(world)["state"], start(world)["state"]
    assert result_of(complete_url(APP_SECRETS["code"], first, None)) == "connected"

    assert result_of(complete_url(APP_SECRETS["code"], second, None)) == "already_connected"
    assert world.store.row["app_id"] == 4242


def test_a_setup_state_cannot_complete_against_a_workspace_state_row(world):
    # The signed state says "setup" but the stored row belongs to a workspace setup.
    world.owner = "owner"
    workspace_nonce_state = world.start("owner")["state"]
    world.owner = OWNER
    (nonce,) = world.store.states
    forged = start(world)
    world.store.states[nonce]["origin"] = "workspace"
    for key in [k for k in world.store.states if k != nonce]:
        del world.store.states[key]

    assert result_of(complete_url(APP_SECRETS["code"], forged["state"], None)) == "github_error"
    assert world.store.row is None
    assert workspace_nonce_state


def test_a_workspace_state_cannot_complete_against_a_setup_row(world):
    world.owner = "owner"
    state = world.start("owner")["state"]
    for row in world.store.states.values():
        row["origin"] = "setup"

    url = complete_url(APP_SECRETS["code"], state, None)

    assert "reason=invalid_state" in url
    assert world.store.row is None


# --- the endpoint ---


@pytest.fixture
def client(world, monkeypatch):
    def as_user(user_id):
        app.dependency_overrides[get_current_user] = lambda: make_user(user_id)

    monkeypatch.setattr(
        setup, "start_for_platform", lambda user, *args, **kwargs: {"state": "s", "manifest": {}}
    )
    http = TestClient(app)
    http.as_user = as_user  # type: ignore[attr-defined]
    yield http
    app.dependency_overrides.clear()


def test_anonymous_callers_get_401(client):
    assert client.post(MANIFEST, json={"target": "personal"}).status_code == 401


@pytest.mark.parametrize("user_id", ["owner", "admin", "reviewer", "stranger"])
def test_a_workspace_owner_or_anyone_else_gets_403(client, user_id):
    client.as_user(user_id)
    assert client.post(MANIFEST, json={"target": "personal"}).status_code == 403


def test_the_platform_owner_gets_200_and_no_workspace_id(client):
    client.as_user(OWNER)
    response = client.post(MANIFEST, json={"target": "personal"})
    assert response.status_code == 200
    assert "workspaceId" not in response.text


def test_the_endpoint_takes_no_workspace_or_replace_flag(client):
    client.as_user(OWNER)
    for extra in ({"workspaceId": "ws-main"}, {"confirmReplace": True}):
        assert client.post(MANIFEST, json={"target": "personal", **extra}).status_code == 422


# --- GET /integrations/github/status: where the App comes from, for step 3 of the wizard ---


@pytest.mark.parametrize(
    ("stored", "configured", "expected"),
    [(True, True, "in_app"), (False, True, "server_settings"), (False, False, None)],
)
def test_github_status_says_where_the_app_comes_from(monkeypatch, stored, configured, expected):
    from types import SimpleNamespace

    from policydesk_api.services import github_app_credentials as credentials
    from policydesk_api.services import repository_connections

    monkeypatch.setattr(
        repository_connections, "get_github_app", lambda: SimpleNamespace(configured=configured)
    )
    monkeypatch.setattr(credentials, "load_stored_app", lambda: object() if stored else None)

    assert repository_connections.github_status() == {"configured": configured, "source": expected}


# --- review round 1: who may replace an App the wizard created, and an expired wizard state ---


def connect_in_wizard(world):
    assert result_of(complete_url(APP_SECRETS["code"], start(world)["state"], None)) == "connected"


def test_a_workspace_owner_cannot_replace_an_app_the_wizard_created(world):
    connect_in_wizard(world)

    with pytest.raises(Exception) as refused:
        world.start(
            "owner", confirm_replace=True
        )  # an Owner of a workspace, not the Platform owner

    assert refused.value.status_code == 403
    assert world.store.row["connected_by"] == OWNER


def test_status_does_not_offer_replacing_it_to_a_workspace_owner(world):
    connect_in_wizard(world)

    assert world.status("owner")["canReplace"] is False


def test_the_platform_owner_can_still_replace_it(world):
    world.db.join(W_MAIN, OWNER, "owner")
    connect_in_wizard(world)

    assert world.status(OWNER)["canReplace"] is True
    assert world.start(OWNER, confirm_replace=True)["state"]


def test_an_app_whose_workspace_was_deleted_is_not_a_back_door(world):
    # The workspace column is nulled when its workspace is deleted, which looks the same as a wizard App.
    world.owner = "owner"
    world.connect("owner")
    world.owner = OWNER
    world.store.row["workspace_id"] = None

    with pytest.raises(Exception) as refused:
        world.start("attacker", W_OTHER, confirm_replace=True)

    assert refused.value.status_code == 403


def test_an_expired_wizard_state_returns_to_the_wizard(world):
    begun = start(world)

    with time_machine.travel(datetime.now(UTC) + timedelta(minutes=11), tick=False):
        url = complete_url(APP_SECRETS["code"], begun["state"], None)

    assert result_of(url) == "expired"
    assert world.store.row is None


def test_platform_replacement_requires_matching_slug_and_current_app(world):
    assert result_of(complete_url(APP_SECRETS["code"], start(world)["state"], None)) == "connected"
    with pytest.raises(Exception) as refused:
        setup.start_for_platform(
            world.user(OWNER), "personal", None, replace=True, confirm_slug="wrong"
        )
    assert refused.value.status_code == 422
    slug = world.store.row["slug"]
    started = setup.start_for_platform(
        world.user(OWNER), "personal", None, replace=True, confirm_slug=slug
    )
    world.store.row["app_id"] = 9999
    assert (
        result_of(complete_url(APP_SECRETS["code"], started["state"], None)) == "already_connected"
    )
    assert world.store.row["app_id"] == 9999


def test_platform_replacement_commits_after_confirmation(world):
    assert result_of(complete_url(APP_SECRETS["code"], start(world)["state"], None)) == "connected"
    world.store.row["app_id"] = 9999
    started = setup.start_for_platform(
        world.user(OWNER),
        "personal",
        None,
        replace=True,
        confirm_slug=world.store.row["slug"],
    )
    assert result_of(complete_url(APP_SECRETS["code"], started["state"], None)) == "connected"
    assert world.store.row["app_id"] == 4242
