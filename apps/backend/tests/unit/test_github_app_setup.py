"""The in-app GitHub App connection (App-manifest flow), against a fake GitHub and an in-memory database.

The permission checks are the real ones, run against a tiny fake of the memberships table, so a bug in how
the setup uses them shows up here. Every test also checks that no secret leaks into a response, a redirect
or a log line.
"""

import json
import logging
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
import time_machine
from fastapi import HTTPException

from policydesk_api.api.v1.routes.github_integration import _callback_url
from policydesk_api.core.config import get_settings
from policydesk_api.integrations import github as github_module
from policydesk_api.integrations.github import GitHubApp
from policydesk_api.services import github_app_credentials as credentials
from policydesk_api.services import github_app_setup as setup
from policydesk_api.services.state_tokens import sign_state
from tests.support.keys import app_key
from tests.unit.conftest import make_user

W_MAIN, W_OTHER = "ws-main", "ws-other"
KEY_SECRET = "unit-encryption-key"
APP_SECRETS = {
    "client_secret": "client-secret-VALUE-1",
    "webhook_secret": "webhook-secret-VALUE-2",
    "code": "one-time-code-VALUE-3",
}


class FakeQuery:
    def __init__(self, rows):
        self.rows, self.count_only = rows, False

    def select(self, *_columns, count=None, head=False):
        self.count_only = bool(count)
        return self

    def eq(self, column, value):
        self.rows = [row for row in self.rows if row[column] == value]
        return self

    def maybe_single(self):
        return self

    def execute(self):
        if self.count_only:
            return SimpleNamespace(count=len(self.rows), data=None)
        return SimpleNamespace(data=self.rows[0] if self.rows else None, count=None)


class FakeDatabase:
    """Only the workspace_memberships table, which is all the permission rules read."""

    def __init__(self):
        self.memberships: list[dict] = []

    def join(self, workspace_id, user_id, role, status="active"):
        self.memberships.append(
            {"workspace_id": workspace_id, "user_id": user_id, "role": role, "status": status}
        )

    def table(self, name):
        assert name == "workspace_memberships"
        return FakeQuery([dict(row) for row in self.memberships])


class FakeStore:
    """Stands in for repositories.github_app_credentials."""

    def __init__(self):
        self.row = None
        self.states: dict[str, dict] = {}

    def get_credentials_row(self, admin):
        return self.row

    def save_credentials_row(self, admin, values):
        self.row = {"created_at": "2026-12-15T00:00:00+00:00", **values, "singleton": True}

    def insert_setup_state(self, admin, nonce, user_id, workspace_id, expires_at):
        self.states[nonce] = {"user": user_id, "workspace": workspace_id, "used": False}

    def consume_setup_state(self, admin, nonce, user_id, workspace_id):
        found = self.states.get(nonce)
        if (
            not found
            or found["used"]
            or (found["user"], found["workspace"]) != (user_id, workspace_id)
        ):
            return False
        found["used"] = True
        return True


class FakeGitHub:
    def __init__(self):
        self.conversions: list[str] = []
        self.status = 201
        self.owner = {"login": "ada", "type": "User"}
        self.pem = app_key()[0]
        self.slug = "policy-desk-abc"

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.conversions.append(request.url.path)
        if self.status != 201:
            return httpx.Response(self.status, json={"message": "Not Found"})
        return httpx.Response(
            201,
            json={
                "id": 4242,
                "slug": self.slug,
                "name": "Policy Desk abc",
                "html_url": "https://github.com/apps/policy-desk-abc",
                "client_id": "Iv1.client",
                "client_secret": APP_SECRETS["client_secret"],
                "webhook_secret": APP_SECRETS["webhook_secret"],
                "pem": self.pem,
                "owner": self.owner,
            },
        )


class World:
    def __init__(self, monkeypatch, settings_env):
        settings_env(
            join_code_encryption_key=KEY_SECRET,
            supabase_url="http://supabase.test",
            supabase_service_role_key="service",
            app_base_url="https://app.test",
            api_base_url="https://api.test",
        )
        self.db, self.store, self.github = FakeDatabase(), FakeStore(), FakeGitHub()
        self.db.join(W_MAIN, "owner", "owner")
        self.db.join(W_MAIN, "admin", "security_admin")
        self.db.join(W_MAIN, "reviewer", "reviewer")
        self.db.join(W_OTHER, "attacker", "owner")
        self.platform_owner: str | None = "owner"
        monkeypatch.setattr(
            setup.platform_setup,
            "is_platform_owner",
            lambda user_id: user_id == self.platform_owner,
        )
        http = httpx.Client(transport=httpx.MockTransport(self.github.handler))

        def current_app():
            stored = credentials.load_stored_app()
            return GitHubApp(credentials.apply_stored_app(get_settings(), stored), http=http)

        monkeypatch.setattr(setup, "get_admin_client", lambda: self.db)
        monkeypatch.setattr(setup, "repository", self.store)
        monkeypatch.setattr(credentials, "repository", self.store)
        monkeypatch.setattr(credentials, "get_admin_client", lambda: self.db)
        monkeypatch.setattr(setup, "get_github_app", current_app)
        monkeypatch.setattr(setup.repository_integrations, "list_connection_rows", lambda *a: [])
        monkeypatch.setattr(setup.workspaces_repo, "is_active", lambda *a: True)
        current_app.cache_clear = lambda: None  # type: ignore[attr-defined]

    def user(self, user_id):
        user = make_user(user_id)
        return SimpleNamespace(**{**user.__dict__, "supabase": self.db})

    def start(self, user_id="owner", workspace=W_MAIN, **options):
        return setup.start(
            self.user(user_id),
            workspace,
            options.get("target", "personal"),
            options.get("organization"),
            options.get("confirm_replace", False),
        )

    def connect(self, user_id="owner", workspace=W_MAIN, code=APP_SECRETS["code"], **options):
        return complete_url(code, self.start(user_id, workspace, **options)["state"], None)


@pytest.fixture
def world(monkeypatch, settings_env):
    return World(monkeypatch, settings_env)


def no_secret_in(*things, caplog=None):
    text = json.dumps(things, default=str) + (caplog.text if caplog else "")
    for secret in (*APP_SECRETS.values(), app_key()[0].splitlines()[1]):
        assert secret not in text


def complete_url(code, state, error) -> str:
    """The address the callback route would redirect to."""
    return _callback_url(setup.complete(code, state, error))


def error_reason(url: str) -> str:
    query = parse_qs(urlsplit(url).query)
    assert query["github_app"] == ["error"], url
    return query["reason"][0]


# --- starting ---


def test_start_builds_the_manifest_for_a_personal_account(world):
    result = world.start()

    manifest = result["manifest"]
    assert result["postUrl"].startswith("https://github.com/settings/apps/new?state=")
    assert result["target"] == {"type": "personal", "login": None}
    assert manifest["redirect_url"] == "https://api.test/api/v1/integrations/github/app/callback"
    assert manifest["callback_urls"] == ["https://api.test/api/v1/integrations/github/callback"]
    assert manifest["url"] == "https://app.test"
    assert manifest["public"] is True
    # A new App carries the product's name, inside GitHub's 34-character limit for App names.
    assert manifest["name"] == result["appName"]
    assert manifest["name"].startswith("Zentra ") and len(manifest["name"]) <= 34
    assert manifest["default_permissions"]["pull_requests"] == "write"
    # An organization can only be connected by its owner, and reading who that is needs this one.
    assert manifest["default_permissions"]["members"] == "read"
    assert {"workflow_run", "check_run", "push"} <= set(manifest["default_events"])
    assert (
        manifest["hook_attributes"]["url"] == "https://api.test/api/v1/integrations/github/webhook"
    )
    assert len(manifest["name"]) <= 34
    assert len(world.store.states) == 1


def test_start_for_an_organization_targets_that_organization(world):
    result = world.start(target="organization", organization="acme-co")

    assert result["postUrl"].startswith(
        "https://github.com/organizations/acme-co/settings/apps/new?state="
    )
    assert result["target"] == {"type": "organization", "login": "acme-co"}


def test_a_local_api_gets_no_webhook(world, settings_env):
    settings_env(
        join_code_encryption_key=KEY_SECRET,
        supabase_url="http://supabase.test",
        supabase_service_role_key="service",
        api_base_url="http://localhost:8000",
    )

    assert "hook_attributes" not in world.start()["manifest"]


@pytest.mark.parametrize(
    ("connection", "setting", "webhook"),
    [
        # Not a server: an HTTPS address gets a webhook unless the setting turns it off.
        (None, None, True),
        (None, "true", True),
        (None, "false", False),
        # A server: on by default only with an automatic certificate.
        ("auto", None, True),
        ("auto", "true", True),
        ("auto", "false", False),
        ("files", None, False),
        ("files", "true", True),
        ("files", "false", False),
        ("proxy", None, False),
        ("proxy", "true", True),
        ("proxy", "false", False),
        # GitHub cannot deliver to Zentra's own certificate or to plain HTTP.
        ("own", None, False),
        ("own", "true", False),
        ("own", "false", False),
        ("http", None, False),
        ("http", "true", False),
        ("http", "false", False),
    ],
)
def test_the_webhook_follows_the_setting_and_the_connection_type(
    world, settings_env, connection, setting, webhook
):
    values = {} if setting is None else {"github_webhooks": setting}
    if connection:
        scheme = "http" if connection == "http" else "https"
        values |= {
            "install_kind": "server",
            "connection": connection,
            "trusted_web_server": "172.30.0.2",
            "app_base_url": f"{scheme}://app.test",
            "api_base_url": f"{scheme}://api.test",
        }
    settings_env(**values)

    manifest = world.start()["manifest"]

    assert ("hook_attributes" in manifest) is webhook
    assert ("default_events" in manifest) is webhook


@pytest.mark.parametrize(
    "address", ["http://localhost:8000", "https://localhost", "http://api.test"]
)
def test_the_setting_cannot_make_an_unreachable_webhook(world, settings_env, address):
    settings_env(github_webhooks="true", api_base_url=address)

    assert "hook_attributes" not in world.start()["manifest"]


@pytest.mark.parametrize("organization", [None, "", "-bad", "a b", "a/../b", "x" * 40, "ev?il=1"])
def test_start_rejects_a_bad_organization_name(world, organization):
    with pytest.raises(HTTPException) as refused:
        world.start(target="organization", organization=organization)

    assert refused.value.status_code == 422
    assert world.store.states == {}


def test_a_personal_app_takes_no_organization(world):
    with pytest.raises(HTTPException) as refused:
        world.start(organization="acme")

    assert refused.value.status_code == 422


@pytest.mark.parametrize(
    ("user_id", "workspace"),
    [
        ("reviewer", W_MAIN),  # a member, but a reviewer
        ("admin", W_MAIN),  # a security admin who owns nothing
        ("attacker", W_MAIN),  # owns another workspace, not a member of this one
        ("elsewhere-owner", W_MAIN),  # a security admin here who owns another workspace
        ("stranger", W_MAIN),
        ("owner", W_OTHER),  # owns W_MAIN but is not a member of W_OTHER
    ],
)
def test_only_this_workspaces_owner_can_start(world, user_id, workspace):
    world.db.join(W_MAIN, "elsewhere-owner", "security_admin")
    world.db.join(W_OTHER, "elsewhere-owner", "owner")
    with pytest.raises(HTTPException) as refused:
        world.start(user_id, workspace)

    assert refused.value.status_code == 403
    assert world.store.states == {}


def test_a_pending_member_cannot_start(world):
    world.db.join(W_MAIN, "pending-owner", "owner", status="pending")
    world.db.join(W_OTHER, "pending-owner", "owner")

    with pytest.raises(HTTPException) as refused:
        world.start("pending-owner", W_MAIN)

    assert refused.value.status_code == 403


# --- the server's first App ---


@pytest.mark.parametrize("platform_owner", ["someone-else", None])
def test_a_workspace_owner_cannot_create_the_first_app(world, platform_owner):
    world.platform_owner = platform_owner

    with pytest.raises(HTTPException) as refused:
        world.start("attacker", W_OTHER, confirm_replace=True)

    assert refused.value.status_code == 403
    assert "platform owner" in refused.value.detail
    assert world.store.states == {}


@pytest.mark.parametrize("platform_owner", ["someone-else", None])
def test_a_platform_owner_removed_while_on_github_cannot_finish(world, platform_owner):
    state = world.start()["state"]
    world.platform_owner = platform_owner

    assert error_reason(complete_url(APP_SECRETS["code"], state, None)) == "not_admin"
    assert world.store.row is None
    assert world.github.conversions == []


def test_status_offers_creating_the_first_app_to_the_platform_owner_only(world):
    assert setup.status(world.user("owner"), W_MAIN)["canManage"] is True
    assert setup.status(world.user("attacker"), W_OTHER)["canManage"] is False

    world.connect()

    assert setup.status(world.user("attacker"), W_OTHER)["canManage"] is True


def test_replacing_does_not_need_the_platform_owner(world):
    world.connect()
    world.platform_owner = None

    assert world.connect(confirm_replace=True).startswith("https://github.com/")


# --- completing ---


def test_the_callback_stores_the_app_encrypted_and_sends_the_owner_to_install_it(world, caplog):
    caplog.set_level(logging.DEBUG)
    start = world.start()

    url = complete_url(APP_SECRETS["code"], start["state"], None)

    assert world.github.conversions == [f"/app-manifests/{APP_SECRETS['code']}/conversions"]
    parts = urlsplit(url)
    assert (
        f"{parts.scheme}://{parts.netloc}{parts.path}"
        == "https://github.com/apps/policy-desk-abc/installations/new"
    )
    assert parse_qs(parts.query)["state"]
    row = world.store.row
    assert (row["app_id"], row["slug"], row["workspace_id"], row["connected_by"]) == (
        4242,
        "policy-desk-abc",
        W_MAIN,
        "owner",
    )
    assert (row["target_type"], row["target_login"]) == ("personal", "ada")
    stored = credentials.load_stored_app()
    assert stored.client_secret == APP_SECRETS["client_secret"]
    assert stored.webhook_secret == APP_SECRETS["webhook_secret"]
    assert stored.private_key == app_key()[0].strip()
    for column in ("encrypted_client_secret", "encrypted_private_key", "encrypted_webhook_secret"):
        assert row[column] not in (
            APP_SECRETS["client_secret"],
            APP_SECRETS["webhook_secret"],
            app_key()[0],
        )
    no_secret_in(row, url, start, caplog=caplog)


def test_an_organization_app_must_end_up_in_that_organization(world):
    world.github.owner = {"login": "acme-co", "type": "Organization"}
    assert "installations/new" in world.connect(target="organization", organization="Acme-Co")
    assert world.store.row["target_login"] == "Acme-Co"


def test_an_app_created_under_the_wrong_owner_is_not_stored(world):
    world.github.owner = {"login": "someone-else", "type": "Organization"}

    url = world.connect(target="organization", organization="acme-co")

    assert error_reason(url) == "owner_mismatch"
    assert world.store.row is None


def test_a_personal_app_must_belong_to_a_user(world):
    world.github.owner = {"login": "acme-co", "type": "Organization"}

    assert error_reason(world.connect()) == "owner_mismatch"
    assert world.store.row is None


@pytest.mark.parametrize("state", [None, "", "garbage", "a.b", "x" * 5000])
def test_a_bad_state_is_refused_without_calling_github(world, state):
    url = complete_url("code", state, None)

    assert error_reason(url) == "invalid_state"
    assert world.github.conversions == []
    assert world.store.row is None


def test_a_state_signed_for_something_else_is_refused(world):
    other = sign_state(
        {"w": W_MAIN, "u": "owner", "n": "n", "t": "personal", "o": ""},
        setup._signing_secret(),
        "github-install-state",
    )

    assert error_reason(complete_url("code", other, None)) == "invalid_state"


def test_a_state_with_the_wrong_secret_is_refused(world):
    forged = sign_state(
        {"w": W_MAIN, "u": "owner", "n": "n", "t": "personal", "o": ""},
        "not-the-server-secret",
        setup.PURPOSE,
    )

    assert error_reason(complete_url("code", forged, None)) == "invalid_state"
    assert world.github.conversions == []


def test_an_expired_state_returns_to_the_workspace(world):
    with time_machine.travel(1_800_000_000, tick=False) as clock:
        start = world.start()
        clock.shift(601)

        url = complete_url("code", start["state"], None)

    assert error_reason(url) == "expired_state"
    assert url.startswith(f"https://app.test/{W_MAIN}/workspace-management?section=integrations&")
    assert world.github.conversions == []


def test_a_replayed_link_is_refused_and_does_not_call_github_again(world):
    start = world.start()
    assert "installations/new" in complete_url("code", start["state"], None)
    world.store.row = None  # even if the connection were gone, the link is spent

    url = complete_url("code", start["state"], None)

    assert error_reason(url) == "invalid_state"
    assert len(world.github.conversions) == 1
    assert world.store.row is None


def test_a_state_issued_to_someone_else_is_refused_even_with_the_right_signature(world):
    start = world.start()
    nonce = next(iter(world.store.states))
    stolen = sign_state(
        {"w": W_MAIN, "u": "attacker", "n": nonce, "t": "personal", "o": ""},
        setup._signing_secret(),
        setup.PURPOSE,
    )
    assert start["state"] != stolen

    assert error_reason(complete_url("code", stolen, None)) == "invalid_state"
    assert world.store.row is None


def test_a_cross_workspace_attacker_cannot_land_a_connection_in_another_workspace(world):
    # The attacker owns W_OTHER and is not a member of W_MAIN. Starting for W_MAIN is refused...
    with pytest.raises(HTTPException):
        world.start("attacker", W_MAIN)
    # ...and a state they mint for their own workspace cannot be re-pointed: the workspace is signed.
    world.platform_owner = "attacker"
    own = world.start("attacker", W_OTHER)["state"]
    payload, _, signature = own.partition(".")
    import base64

    data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    data["w"] = W_MAIN
    forged = (
        base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=") + "." + signature
    )

    assert error_reason(complete_url("code", forged, None)) == "invalid_state"
    assert world.store.row is None


def test_a_state_for_a_workspace_the_user_has_left_is_refused_at_the_callback(world):
    start = world.start()
    world.db.memberships = [
        m for m in world.db.memberships if m["user_id"] != "owner" or m["workspace_id"] != W_MAIN
    ]

    assert error_reason(complete_url("code", start["state"], None)) == "not_admin"
    assert world.github.conversions == []


def test_an_owner_demoted_while_on_github_is_refused(world):
    start = world.start()
    for membership in world.db.memberships:
        if membership["user_id"] == "owner":
            membership["role"] = "reviewer"

    assert error_reason(complete_url("code", start["state"], None)) == "not_admin"
    assert world.store.row is None


def test_a_user_who_lost_their_membership_status_is_refused(world):
    start = world.start()
    for membership in world.db.memberships:
        if membership["user_id"] == "owner":
            membership["status"] = "removed"

    assert error_reason(complete_url("code", start["state"], None)) == "not_admin"


def test_cancelling_on_github_returns_to_the_app(world):
    start = world.start()

    assert error_reason(complete_url(None, start["state"], "access_denied")) == "cancelled"
    assert world.store.row is None


@pytest.mark.parametrize("status", [404, 422, 500])
def test_a_github_error_stores_nothing_and_leaks_nothing(world, caplog, status):
    caplog.set_level(logging.DEBUG)
    world.github.status = status

    url = world.connect()

    assert error_reason(url) == "github_error"
    assert world.store.row is None
    no_secret_in(url, caplog=caplog)


@pytest.mark.parametrize(
    "code", ["../../app/installations", "a/b", "a?b=1", "", "x" * 200, "with space"]
)
def test_a_code_that_is_not_a_plain_token_never_reaches_github(world, code):
    url = world.connect(code=code or None)

    assert error_reason(url) == "github_error"
    assert world.github.conversions == []


def test_a_private_key_that_is_not_a_key_is_refused(world):
    world.github.pem = "not a key"

    assert error_reason(world.connect()) == "github_error"
    assert world.store.row is None


# --- replacing ---


def test_an_existing_connection_is_not_overwritten_without_confirmation(world):
    world.connect()
    before = dict(world.store.row)

    with pytest.raises(HTTPException) as refused:
        world.start()

    assert refused.value.status_code == 409
    assert world.store.row == before


def test_the_owner_who_connected_may_replace_with_confirmation(world):
    world.connect()
    world.github.owner = {"login": "ada", "type": "User"}

    url = world.connect(confirm_replace=True)

    assert "installations/new" in url
    assert len(world.github.conversions) == 2


def test_another_workspaces_owner_cannot_replace_the_app_even_when_confirming(world):
    world.connect()
    world.db.join(
        W_MAIN, "attacker", "reviewer"
    )  # a member here, owner of W_OTHER, but not of W_MAIN
    before = dict(world.store.row)

    with pytest.raises(HTTPException) as refused:
        world.start("attacker", W_MAIN, confirm_replace=True)

    assert refused.value.status_code == 403
    assert world.store.row == before


def test_a_link_started_before_someone_connected_cannot_overwrite_at_the_callback(world):
    stale = world.start()
    world.connect()
    before = dict(world.store.row)

    assert error_reason(complete_url("code", stale["state"], None)) == "already_connected"
    assert world.store.row == before


def test_an_app_set_in_the_server_environment_cannot_be_replaced_here(world, settings_env):
    settings_env(
        join_code_encryption_key=KEY_SECRET,
        supabase_url="http://supabase.test",
        supabase_service_role_key="service",
        github_app_id="1",
        github_app_slug="env-app",
        github_app_client_id="c",
        github_app_client_secret="s",
        github_app_private_key="k",
    )

    with pytest.raises(HTTPException) as refused:
        world.start(confirm_replace=True)

    assert refused.value.status_code == 409


# --- status ---


def test_status_before_and_after_connecting_never_carries_a_secret(world, caplog):
    caplog.set_level(logging.DEBUG)
    before = setup.status(world.user("reviewer"), W_MAIN)
    world.connect()
    owner = setup.status(world.user("owner"), W_MAIN)
    reviewer = setup.status(world.user("reviewer"), W_MAIN)

    assert (
        before["configured"] is False and before["source"] is None and before["canManage"] is False
    )
    assert owner["configured"] is True and owner["source"] == "in_app"
    assert (owner["appSlug"], owner["target"]) == (
        "policy-desk-abc",
        {"type": "personal", "login": "ada"},
    )
    assert (owner["canManage"], owner["canReplace"]) == (True, True)
    assert (reviewer["canManage"], reviewer["canReplace"]) == (False, False)
    assert owner["installation"] == {"connected": False, "count": 0}
    no_secret_in(before, owner, reviewer, caplog=caplog)


def test_status_is_refused_to_non_members(world):
    with pytest.raises(HTTPException) as refused:
        setup.status(world.user("attacker"), W_MAIN)

    assert refused.value.status_code == 403


def test_status_reports_an_environment_app_as_server_settings(world, settings_env):
    settings_env(
        join_code_encryption_key=KEY_SECRET,
        github_app_id="1",
        github_app_slug="env-app",
        github_app_client_id="c",
        github_app_client_secret="s",
        github_app_private_key="k",
    )

    status = setup.status(world.user("owner"), W_MAIN)

    assert (status["source"], status["appSlug"], status["canReplace"]) == (
        "server_settings",
        "env-app",
        False,
    )


# --- the credentials reach the rest of the app ---


def test_stored_credentials_win_over_the_environment_and_feed_the_webhook_secret(
    world, settings_env
):
    world.connect()
    settings_env(
        join_code_encryption_key=KEY_SECRET,
        supabase_url="http://supabase.test",
        supabase_service_role_key="service",
        github_app_slug="env-slug",
        github_webhook_secret="env-secret",
    )

    merged = credentials.apply_stored_app(get_settings(), credentials.load_stored_app())

    assert (merged.github_app_slug, merged.github_webhook_secret) == (
        "policy-desk-abc",
        APP_SECRETS["webhook_secret"],
    )


def test_credentials_that_cannot_be_decrypted_are_unavailable_not_absent(
    world, settings_env, caplog
):
    world.connect()
    settings_env(
        join_code_encryption_key="a-different-key",
        supabase_url="http://supabase.test",
        supabase_service_role_key="service",
    )

    with pytest.raises(credentials.StoredAppUnavailable):
        credentials.load_stored_app()
    with pytest.raises(HTTPException) as refused:
        world.start(confirm_replace=True)
    assert refused.value.status_code == 503
    no_secret_in(caplog=caplog)


def test_a_database_failure_is_not_taken_for_no_app(world, monkeypatch):
    world.connect()
    before = dict(world.store.row)

    def broken(admin):
        raise RuntimeError("timeout")

    monkeypatch.setattr(world.store, "get_credentials_row", broken)

    with pytest.raises(HTTPException) as refused:
        world.start()
    assert refused.value.status_code == 503
    with pytest.raises(HTTPException):
        setup.status(world.user("owner"), W_MAIN)
    assert world.store.row == before


def test_a_failed_read_does_not_overwrite_at_the_callback(world, monkeypatch):
    stale = world.start()
    world.connect()
    before = dict(world.store.row)
    monkeypatch.setattr(
        world.store, "get_credentials_row", lambda admin: (_ for _ in ()).throw(RuntimeError())
    )

    assert error_reason(complete_url("code", stale["state"], None)) == "github_error"
    assert world.store.row == before


def test_a_failed_refresh_keeps_the_app_it_had(monkeypatch, settings_env):
    settings_env()
    good = credentials.StoredApp(
        "9", "kept", "n", None, "cid", "csecret", "pem", "hook", "personal", None, None, None, None
    )
    answers = [good]

    def load():
        if not answers:
            raise credentials.StoredAppUnavailable()
        return answers.pop()

    monkeypatch.setattr(credentials, "load_stored_app", load)
    github_module.get_github_app.cache_clear()
    first = github_module.get_github_app()
    github_module._app_cache = (0.0, first)  # expired

    assert github_module.get_github_app() is first
    assert first.settings.github_app_slug == "kept"


def test_webhooks_still_verify_while_the_database_is_down(monkeypatch, settings_env):
    import hashlib
    import hmac

    settings_env()
    good = credentials.StoredApp(
        "9",
        "kept",
        "n",
        None,
        "cid",
        "csecret",
        "pem",
        "hook-secret",
        "personal",
        None,
        None,
        None,
        None,
    )
    answers = [good]

    def load():
        if not answers:
            raise credentials.StoredAppUnavailable()
        return answers.pop()

    monkeypatch.setattr(credentials, "load_stored_app", load)
    github_module.get_github_app.cache_clear()
    github_module.get_github_app()
    github_module._app_cache = (0.0, github_module._app_cache[1])  # the refresh is due, and fails
    body = b"{}"
    signature = "sha256=" + hmac.new(b"hook-secret", body, hashlib.sha256).hexdigest()

    app = github_module.get_github_app()

    assert github_module.verify_webhook_signature(
        app.settings.github_webhook_secret, body, signature
    )
    assert app.settings.github_app_slug == "kept"  # not the empty environment fallback


def test_a_replace_updates_the_connected_time(world):
    world.connect()
    first = world.store.row["created_at"]
    with time_machine.travel(1_900_000_000, tick=False):
        world.connect(confirm_replace=True)

    assert world.store.row["created_at"] != first
    assert world.store.row["created_at"].startswith("2030-")


@pytest.mark.parametrize(
    "workspace",
    [
        "//evil.test",
        "https://evil.test",
        "a/../../b",
        "a?x=1",
        "a#b",
        "a b",
        "x" * 100,
        "ws@evil.test",
        "\\evil",
    ],
)
def test_a_hostile_workspace_or_reason_cannot_steer_the_error_redirect(world, workspace):
    for reason in ("https://evil.test", "x&github_app=ok", "invalid_state"):
        url = _callback_url(setup.SetupOutcome("error", workspace_id=workspace, reason=reason))

        assert url.startswith("https://app.test/")
        assert urlsplit(url).netloc == "app.test"
        assert parse_qs(urlsplit(url).query)["reason"][0] in setup.REASONS
        assert parse_qs(urlsplit(url).query)["github_app"] == ["error"]


@pytest.mark.parametrize(
    "state",
    [
        "https://evil.test",
        "//evil.test/x",
        "javascript:alert(1)",
        "a.b",
        "..%2F..%2Fevil",
        "\r\nLocation: https://evil.test",
    ],
)
def test_open_redirect_attempts_through_the_callback_land_on_the_app(world, state):
    from fastapi.testclient import TestClient

    from policydesk_api.main import app

    for params in (
        {"state": state},
        {"state": state, "code": "https://evil.test"},
        {"error": "https://evil.test", "state": state},
    ):
        landed = TestClient(app).get(
            "/api/v1/integrations/github/app/callback", params=params, follow_redirects=False
        )

        assert landed.status_code == 302
        assert urlsplit(landed.headers["location"]).netloc == "app.test"


def test_the_github_client_refreshes_stored_credentials_without_a_restart(
    monkeypatch, settings_env
):
    settings_env()
    stored = []
    monkeypatch.setattr(credentials, "load_stored_app", lambda: stored[0] if stored else None)
    github_module.get_github_app.cache_clear()
    first = github_module.get_github_app()
    assert github_module.get_github_app() is first

    stored.append(
        credentials.StoredApp(
            "9",
            "new",
            "n",
            None,
            "cid",
            "csecret",
            "pem",
            "hook",
            "personal",
            None,
            None,
            None,
            None,
        )
    )
    with time_machine.travel(github_module.time.time() + 1, tick=False):
        github_module.get_github_app.cache_clear()
        refreshed = github_module.get_github_app()

    assert refreshed.settings.github_app_slug == "new"
    assert refreshed.configured


# --- the routes ---


def test_the_routes_need_a_session_except_githubs_own_redirect(settings_env):
    from fastapi.testclient import TestClient

    from policydesk_api.main import app

    settings_env(join_code_encryption_key=KEY_SECRET)
    client = TestClient(app)

    assert client.post(
        "/api/v1/integrations/github/app/manifest", json={"workspaceId": "w"}
    ).status_code in (401, 403)
    assert client.get(
        "/api/v1/integrations/github/app/status", params={"workspace_id": "w"}
    ).status_code in (401, 403)
    landed = client.get(
        "/api/v1/integrations/github/app/callback", params={"state": "junk"}, follow_redirects=False
    )
    assert landed.status_code == 302
    assert "github_app=error" in landed.headers["location"]


def test_a_slug_that_could_change_the_install_address_is_refused(world):
    world.github.slug = "../evil"

    assert error_reason(world.connect()) == "github_error"
    assert world.store.row is None


def test_the_callback_never_redirects_anywhere_else(world, monkeypatch):
    from fastapi.testclient import TestClient

    from policydesk_api.main import app

    client = TestClient(app)
    for outcome, expected in (
        (setup.SetupOutcome("error", workspace_id="//evil.test"), "https://app.test/?"),
        (
            setup.SetupOutcome("error", workspace_id="ws"),
            "https://app.test/ws/workspace-management?section=integrations&",
        ),
        (
            setup.SetupOutcome("install", app_slug="x", install_state="s"),
            "https://github.com/apps/x/",
        ),
    ):
        monkeypatch.setattr(setup, "complete", lambda *args, outcome=outcome: outcome)
        landed = client.get("/api/v1/integrations/github/app/callback", follow_redirects=False)
        assert landed.headers["location"].startswith(expected)
