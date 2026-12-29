"""GitHub's redirect must not connect an account to a workspace on its own.

The callback is a plain browser navigation, so it cannot tell who is signed in. Someone could send their
install link to another GitHub user and receive that user's installation in their own workspace. Linking
is therefore finished by the signed-in app, which has to be the user who started it.
"""

from dataclasses import replace
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
import time_machine
from fastapi import HTTPException

from policydesk_api.integrations import github as github_client
from policydesk_api.integrations.github import GitHubError, Installation
from policydesk_api.services import repository_connections as connections
from tests.unit.conftest import SECRET, make_user

INSTALLATION = Installation(
    id=77, account_login="octo", account_type="Organization", suspended=False
)


class FakeApp:
    configured = True
    settings = SimpleNamespace(github_app_client_secret=SECRET)

    def __init__(self) -> None:
        self.installations = [INSTALLATION]
        self.controls = True
        self.needs_permission: set[int] = set()

    def exchange_code(self, code):
        return "user-token"

    def user_installations(self, token):
        return self.installations

    def get_installation(self, installation_id):
        return next(item for item in self.installations if item.id == installation_id)

    def controlled_repository_count(self, token, user_id, installation):
        if installation.id in self.needs_permission:
            raise github_client.MembersPermissionMissing(installation.account_login)
        return 3 if self.controls else None

    def get_user(self, token):
        return 1, "ada"

    def install_url(self, state):
        return f"https://github.test/install?state={state}"


class FakeConnections:
    def __init__(self) -> None:
        self.claims: dict[int, str] = {}
        self.saved: list[dict] = []
        self.accounts: dict[str, list[tuple[int, str]]] = {}

    def claim_for(self, workspace_id, installation_id, account_login):
        """A row another request has already committed."""
        self.accounts.setdefault(workspace_id, []).append((installation_id, account_login))

    def claim_connection(self, admin, values):
        """What claim_repository_connection decides in the database, under the workspace's lock."""
        held = self.accounts.setdefault(values["workspace_id"], [])
        login = values["account_login"].casefold()
        if held and not any(
            iid == values["installation_id"] or other.casefold() == login for iid, other in held
        ):
            return {"outcome": "other_account", "account_login": held[0][1]}
        if (
            self.claims.get(values["installation_id"], values["workspace_id"])
            != values["workspace_id"]
        ):
            return {"outcome": "claimed_elsewhere"}
        self.claims[values["installation_id"]] = values["workspace_id"]
        held.append((values["installation_id"], values["account_login"]))
        self.saved.append(values)
        row = {"id": f"connection-{values['installation_id']}", **values}
        return {"outcome": "linked", "connection": row}

    def list_installation_claims(self, admin, ids):
        return {key: value for key, value in self.claims.items() if key in ids}

    def get_connection_by_installation(self, admin, installation_id):
        workspace = self.claims.get(installation_id)
        return (
            {"id": f"connection-{installation_id}", "workspace_id": workspace}
            if workspace
            else None
        )

    def list_connection_rows(self, client, workspace_id):
        return []


@pytest.fixture
def github(settings_env, monkeypatch):
    settings_env(github_app_client_secret=SECRET, app_base_url="https://app.test")
    app, store = FakeApp(), FakeConnections()
    monkeypatch.setattr(connections, "get_github_app", lambda: app)
    monkeypatch.setattr(connections, "repository", store)
    monkeypatch.setattr(connections, "get_admin_client", object)
    monkeypatch.setattr(connections, "is_active_owner", lambda *args: True)
    monkeypatch.setattr(connections.workspaces_repo, "is_active", lambda *args: True)
    monkeypatch.setattr(connections, "require_github_connection_manager", lambda *args: None)
    app.store = store
    return app


def callback(installation_id="77", user="initiator", workspace="w-1", **extra):
    state = connections.sign_install_state(workspace, user, SECRET)
    url, connection = connections.complete_github_installation(
        installation_id, state, "code", **extra
    )
    parts = urlsplit(url)
    return parts.path, {key: values[0] for key, values in parse_qs(parts.query).items()}, connection


def test_returning_from_the_install_page_links_nothing_yet(github):
    path, query, connection = callback()

    assert (path, query["github"], query["installation"]) == ("/w-1/repositories", "confirm", "77")
    assert connection is None
    assert github.store.saved == []


def test_the_user_who_started_it_finishes_the_connection(github):
    token = callback()[1]["token"]

    connection = connections.link_pending_installation(make_user("initiator"), "w-1", token, 77)

    assert (
        connection["workspace_id"],
        connection["connected_by"],
        connection["installation_id"],
    ) == ("w-1", "initiator", 77)


def test_someone_else_who_followed_the_link_cannot_finish_it(github):
    # The attacker's state, GitHub approval by the victim, redirect lands in the victim's browser.
    token = callback(user="attacker")[1]["token"]

    with pytest.raises(HTTPException) as refused:
        connections.link_pending_installation(make_user("victim"), "w-1", token, 77)

    assert refused.value.status_code == 403
    assert github.store.saved == []


@pytest.mark.parametrize(("workspace", "installation_id"), [("w-2", 77), ("w-1", 78)])
def test_the_approval_covers_one_workspace_and_installation(github, workspace, installation_id):
    token = callback()[1]["token"]

    with pytest.raises(HTTPException) as refused:
        connections.link_pending_installation(
            make_user("initiator"), workspace, token, installation_id
        )

    assert (refused.value.status_code, github.store.saved) == (403, [])


def test_the_approval_expires(github):
    with time_machine.travel(1_800_000_000, tick=False) as clock:
        token = callback()[1]["token"]
        clock.shift(600)

        with pytest.raises(HTTPException) as refused:
            connections.link_pending_installation(make_user("initiator"), "w-1", token, 77)

    assert refused.value.status_code == 410


def test_an_installation_this_workspace_already_has_is_refreshed_directly(github):
    github.store.claims = {77: "w-1"}

    _, query, connection = callback()

    assert query == {"github": "connected"}
    assert connection["workspace_id"] == "w-1"


def test_the_workspaces_own_account_is_reconnected_even_when_another_is_free(github):
    """A second account cannot be added, so offering only that one would leave no way to reconnect."""
    mine = Installation(id=88, account_login="ada", account_type="User", suspended=False)
    github.installations = [INSTALLATION, mine]
    github.store.claims = {77: "w-1"}

    _, query, connection = callback(None)

    assert query == {"github": "connected"}
    assert connection["installation_id"] == 77


@pytest.mark.parametrize("route", ["list", "link"])
def test_an_approval_from_before_the_owner_rule_has_to_start_again(github, route):
    """It proved only that the person could see the repositories, so it must not link anything now."""
    old = connections._sign(
        {"w": "w-1", "u": "initiator", "i": [77]}, SECRET, "github-install-choice"
    )

    with pytest.raises(HTTPException) as refused:
        if route == "list":
            connections.list_pending_installations(make_user("initiator"), "w-1", old)
        else:
            connections.link_pending_installation(make_user("initiator"), "w-1", old, 77)

    assert refused.value.status_code == 410
    assert github.store.saved == []


def test_an_installation_another_workspace_has_is_refused(github):
    github.store.claims = {77: "w-2"}

    _, query, connection = callback()

    assert (query, connection, github.store.saved) == (
        {"github": "error", "reason": "already_connected"},
        None,
        [],
    )


@pytest.mark.parametrize("installation_id", ["77", None], ids=["after-install", "after-authorize"])
def test_the_connecting_user_must_control_the_account(github, installation_id):
    github.controls = False

    _, query, connection = callback(installation_id)

    assert query == {"github": "error", "reason": "installation_not_accessible"}
    assert (connection, github.store.saved) == (None, [])


@pytest.mark.parametrize("installation_id", ["77", None], ids=["after-install", "after-authorize"])
def test_a_missing_members_permission_is_not_reported_as_not_being_an_owner(
    github, installation_id
):
    github.needs_permission = {77}

    _, query, connection = callback(installation_id)

    assert query == {"github": "error", "reason": "permission_missing"}
    assert (connection, github.store.saved) == (None, [])


def test_the_picker_names_the_accounts_waiting_for_the_permission(github):
    mine = Installation(id=88, account_login="ada", account_type="User", suspended=False)
    github.installations = [INSTALLATION, mine]
    github.needs_permission = {77}

    _, query, _ = callback(None)
    offered = connections.list_pending_installations(make_user("initiator"), "w-1", query["token"])

    assert [item["installationId"] for item in offered] == [88]
    assert offered[0]["awaitingPermission"] == [INSTALLATION.account_login]


def test_installing_on_a_waiting_organization_still_offers_the_accounts_that_work(github):
    mine = Installation(id=88, account_login="ada", account_type="User", suspended=False)
    github.installations = [INSTALLATION, mine]
    github.needs_permission = {77}

    _, query, _ = callback("77")
    offered = connections.list_pending_installations(make_user("initiator"), "w-1", query["token"])

    assert query["github"] == "choose"
    assert [item["installationId"] for item in offered] == [88]
    assert offered[0]["awaitingPermission"] == [INSTALLATION.account_login]


def test_an_installation_the_user_cannot_reach_is_refused(github):
    _, query, _ = callback("999")

    assert query == {"github": "error", "reason": "installation_not_accessible"}


def test_a_non_numeric_installation_is_refused(github):
    assert callback("77abc")[1] == {"github": "error", "reason": "installation_not_found"}


def test_authorizing_offers_a_choice_bound_to_the_initiator(github):
    _, query, connection = callback(None)

    assert (query["github"], connection) == ("choose", None)
    with pytest.raises(HTTPException):
        connections.link_pending_installation(make_user("someone-else"), "w-1", query["token"], 77)


def test_authorizing_with_nothing_installed_continues_to_the_install_page(github):
    github.installations = []

    path, query, _ = callback(None)

    assert path == "/install"
    assert connections.verify_install_state(query["state"], SECRET).user_id == "initiator"


@pytest.mark.parametrize(
    ("extra", "reason"),
    [
        ({"error": "access_denied"}, "cancelled"),
        ({"error": "server_error"}, "github_error"),
        ({"setup_action": "request"}, "approval_requested"),
    ],
)
def test_ways_back_from_github_that_connect_nothing(github, extra, reason):
    assert callback(**extra)[1] == {"github": "error", "reason": reason}


def test_someone_who_stops_owning_this_workspace_while_on_github_is_refused(github, monkeypatch):
    monkeypatch.setattr(connections, "is_active_owner", lambda *args: False)

    assert callback()[1] == {"github": "error", "reason": "not_admin"}


def test_a_forged_state_returns_to_the_app_without_a_workspace(github):
    url, connection = connections.complete_github_installation("77", "forged", "code")

    assert (url, connection) == ("https://app.test/?github=error&reason=invalid_state", None)


# A public App is installed by many accounts: a workspace only ever gets the ones its own owner reaches.


def test_the_choice_never_offers_an_account_another_workspace_holds(github):
    mine = Installation(id=88, account_login="ada", account_type="User", suspended=False)
    github.installations = [INSTALLATION, mine]
    github.store.claims[77] = "w-other"

    _, query, _ = callback(None)

    offered = connections.list_pending_installations(make_user("initiator"), "w-1", query["token"])
    assert [item["installationId"] for item in offered] == [88]


def test_an_account_claimed_after_the_choice_was_offered_cannot_be_linked(github):
    _, query, _ = callback(None)
    github.store.claims[77] = "w-other"

    with pytest.raises(HTTPException) as refused:
        connections.link_pending_installation(make_user("initiator"), "w-1", query["token"], 77)

    assert refused.value.status_code == 409
    assert github.store.saved == []


# One account per workspace: the app only ever shows one, so a second would sync unseen.


def connected_to(github, monkeypatch, *rows):
    monkeypatch.setattr(github.store, "list_connection_rows", lambda *_: list(rows))
    for row in rows:
        github.store.claim_for("w-1", row["installation_id"], row["account_login"])


def test_a_second_account_is_refused_until_the_first_is_disconnected(github, monkeypatch):
    _, query, _ = callback(None)
    connected_to(
        github, monkeypatch, {"id": "c-1", "installation_id": 5, "account_login": "other-org"}
    )

    with pytest.raises(HTTPException) as refused:
        connections.link_pending_installation(make_user("initiator"), "w-1", query["token"], 77)

    assert refused.value.status_code == 409
    assert "Disconnect other-org first" in refused.value.detail
    assert github.store.saved == []


@pytest.mark.parametrize(
    "rows",
    [
        # The same connection again.
        [{"id": "c-1", "installation_id": 77, "account_login": "octo"}],
        # The same account after a reinstall nobody told us about.
        [{"id": "c-1", "installation_id": 5, "account_login": "Octo"}],
        # A workspace that already holds two keeps both, and can still reconnect either.
        [
            {"id": "c-1", "installation_id": 5, "account_login": "other-org"},
            {"id": "c-2", "installation_id": 77, "account_login": "octo"},
        ],
    ],
)
def test_the_same_account_can_always_be_reconnected(github, monkeypatch, rows):
    _, query, _ = callback(None)
    connected_to(github, monkeypatch, *rows)

    connections.link_pending_installation(make_user("initiator"), "w-1", query["token"], 77)

    assert [row["installation_id"] for row in github.store.saved] == [77]


def test_two_choices_submitted_at_once_link_only_one_account(github, monkeypatch):
    """Both requests can read the workspace before either has written, so the write has to decide."""
    _, query, _ = callback(None)
    connected_to(github, monkeypatch)  # every read is as stale as the first one
    get_installation = github.get_installation
    logins = {77: "octo", 88: "other-org"}
    monkeypatch.setattr(
        github,
        "get_installation",
        lambda iid: replace(get_installation(iid), account_login=logins[int(iid)]),
    )
    github.store.claim_for("w-1", 88, "other-org")

    with pytest.raises(HTTPException) as refused:
        connections.link_pending_installation(make_user("initiator"), "w-1", query["token"], 77)

    assert refused.value.status_code == 409
    assert github.store.saved == []


def test_a_reinstalled_account_reconnects_in_a_workspace_that_holds_two(github, monkeypatch):
    _, query, _ = callback(None)
    connected_to(
        github,
        monkeypatch,
        {"id": "c-1", "installation_id": 5, "account_login": "other-org"},
        {"id": "c-2", "installation_id": 6, "account_login": "Octo"},
    )

    connections.link_pending_installation(make_user("initiator"), "w-1", query["token"], 77)

    assert [row["installation_id"] for row in github.store.saved] == [77]


def test_a_reinstalled_account_is_offered_before_the_other_one_is_refreshed(github, monkeypatch):
    """A workspace holds two. One was reinstalled while no webhook arrived, so its row has a dead ID."""
    other = Installation(
        id=5, account_login="other-org", account_type="Organization", suspended=False
    )
    stranger = Installation(id=88, account_login="ada", account_type="User", suspended=False)
    github.installations = [other, INSTALLATION, stranger]
    connected_to(
        github,
        monkeypatch,
        {"id": "c-1", "installation_id": 5, "account_login": "other-org"},
        {"id": "c-2", "installation_id": 6, "account_login": "Octo"},
    )
    github.store.claims = {5: "w-1", 6: "w-1"}

    _, query, _ = callback(None)
    offered = connections.list_pending_installations(make_user("initiator"), "w-1", query["token"])

    assert query["github"] == "choose"
    # Only the replacement: a new account could not be added, so it is not offered.
    assert [item["installationId"] for item in offered] == [77]


def test_each_offered_account_says_its_picture_size_and_who_is_choosing(github):
    github.installations = [replace(INSTALLATION, avatar_url="https://avatars.test/u/1")]
    _, query, _ = callback(None)

    assert connections.list_pending_installations(
        make_user("initiator"), "w-1", query["token"]
    ) == [
        {
            "installationId": 77,
            "accountLogin": "octo",
            "accountType": "Organization",
            "avatarUrl": "https://avatars.test/u/1",
            "viewerLogin": "ada",
            "repositoryCount": 3,
            "awaitingPermission": [],
        }
    ]


@pytest.mark.parametrize("installation_id", ["77", None], ids=["after-install", "after-authorize"])
def test_nothing_is_connected_when_github_will_not_say_who_is_asking(
    github, monkeypatch, installation_id
):
    """Control of a personal account is the user's ID matching it, so without the ID there is no proof."""

    def unavailable(token):
        raise GitHubError("GitHub is unavailable.")

    monkeypatch.setattr(github, "get_user", unavailable)

    _, query, connection = callback(installation_id)

    assert query == {"github": "error", "reason": "github_error"}
    assert (connection, github.store.saved) == (None, [])
