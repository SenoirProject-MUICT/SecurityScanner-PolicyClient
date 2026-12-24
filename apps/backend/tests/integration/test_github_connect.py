"""Connecting GitHub, importing, syncing and webhooks, with GitHub faked."""

import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

from tests.integration.conftest import github_returns, send_webhook
from tests.support import github_data as data


def titles(person, workspace, state="open") -> list[str]:
    return sorted(
        item["title"]
        for item in person.get("/review-requests", workspace, params={"state": state}).json()
    )


@pytest.fixture
def installation(github):
    installation = github.install("web-app", "api", owned=True)
    github.open_pull(
        installation,
        "web-app",
        1,
        title="First",
        files=[data.changed_file("a.py", "added"), data.changed_file("b.py", "removed")],
    )
    github.open_pull(installation, "api", 2, title="Second")
    return installation


@pytest.fixture
def connected(team, installation):
    team.connection = team.admin.connect(team.workspace, installation)
    team.installation = installation
    return team


def test_installing_links_the_account_and_imports_it(connected):
    connection = connected.admin.connections(connected.workspace)[0]

    assert (connection["accountLogin"], connection["status"], connection["syncError"]) == (
        connected.installation["login"],
        "active",
        None,
    )
    assert {
        repo["name"]: (repo["isLinked"], repo["syncStatus"], repo["openRequestCount"])
        for repo in connection["repositories"]
    } == {
        "web-app": (True, "succeeded", 1),
        "api": (True, "succeeded", 1),
    }
    assert titles(connected.member, connected.workspace) == ["First", "Second"]
    request = next(
        item
        for item in connected.member.get("/review-requests", connected.workspace).json()
        if item["title"] == "First"
    )
    detail = connected.member.get(f"/review-requests/{request['id']}", connected.workspace).json()
    assert [(file["path"], file["status"]) for file in detail["files"]] == [
        ("a.py", "added"),
        ("b.py", "removed"),
    ]
    assert detail["fileSummary"] == {
        "added": 1,
        "modified": 0,
        "removed": 1,
        "renamed": 0,
        "additions": 4,
        "deletions": 2,
        "total": 2,
    }


def test_githubs_redirect_alone_connects_nothing(team, installation, db):
    query = github_returns(
        team.admin.api, team.admin.start_connect(team.workspace), installation["id"]
    )

    assert query["github"] == "confirm"
    assert db.select("repository_connections", workspace_id=team.workspace) == []


def test_sending_someone_your_install_link_does_not_give_you_their_repositories(
    person, installation, db
):
    attacker, victim = person("Attacker"), person("Victim")
    attackers_workspace = attacker.new_workspace()
    victim.new_workspace()
    state = attacker.start_connect(attackers_workspace)

    # The victim follows the link, installs on their own account, and GitHub returns their browser.
    query = github_returns(victim.api, state, installation["id"], code="victims-code")
    finished = victim.finish_connect(attackers_workspace, query)

    assert finished.status_code == 403, finished.text
    assert db.select("repository_connections", installation_id=installation["id"]) == []


def test_even_a_fellow_security_admin_cannot_finish_someone_elses_connect(team, installation):
    membership = team.admin.membership_in(team.workspace, team.member)
    team.admin.members("set-role", team.workspace, memberId=membership["id"], role="security_admin")
    query = github_returns(
        team.admin.api, team.admin.start_connect(team.workspace), installation["id"]
    )

    assert team.member.finish_connect(team.workspace, query).status_code == 403
    assert team.admin.finish_connect(team.workspace, query).status_code == 201


def test_authorizing_offers_the_installed_account(team, installation):
    query = github_returns(team.admin.api, team.admin.start_connect(team.workspace))
    assert query["github"] == "choose"

    offered = team.admin.get(
        "/integrations/github/pending-installations",
        team.workspace,
        params={"token": query["token"]},
    ).json()
    assert offered == [
        {
            "installationId": installation["id"],
            "accountLogin": installation["login"],
            "accountType": "Organization",
            "avatarUrl": None,
            "viewerLogin": "ada",
            "repositoryCount": 2,
            "awaitingPermission": [],
        }
    ]

    assert team.admin.finish_connect(team.workspace, query, installation["id"]).status_code == 201
    assert titles(team.admin, team.workspace) == ["First", "Second"]


@pytest.mark.parametrize("membership", ["an ordinary member", "no answer"])
def test_a_user_who_cannot_see_every_repository_connects_nothing(
    team, installation, github, db, membership
):
    github.owned = set()
    if membership == "an ordinary member":
        github.member_of = {installation["login"]}
    github.hidden = {installation["repositories"][0]["id"]}

    query = github_returns(
        team.admin.api, team.admin.start_connect(team.workspace), installation["id"]
    )

    assert query == {"github": "error", "reason": "installation_not_accessible"}
    assert db.select("repository_connections", workspace_id=team.workspace) == []


@pytest.mark.parametrize("path", ["after-authorizing", "after-installing"])
def test_administering_an_organizations_repositories_does_not_let_you_connect_it(
    team, installation, github, db, path
):
    """Only an owner of the organization may take its installation into a workspace."""
    github.owned, github.member_of = set(), {installation["login"]}

    query = github_returns(
        team.admin.api,
        team.admin.start_connect(team.workspace),
        installation["id"] if path == "after-installing" else None,
    )

    assert query == {"github": "error", "reason": "installation_not_accessible"}
    assert db.select("repository_connections", workspace_id=team.workspace) == []


def test_an_account_belongs_to_one_workspace(connected, person):
    other = person("Other")
    workspace = other.new_workspace()

    query = github_returns(other.api, other.start_connect(workspace), connected.installation["id"])

    assert query == {"github": "error", "reason": "already_connected"}
    assert connected.admin.connections(connected.workspace)[0]["id"] == connected.connection["id"]


def test_reconnecting_your_own_workspace_keeps_the_connection(connected, db):
    query = github_returns(connected.admin.api, connected.admin.start_connect(connected.workspace))

    assert query == {"github": "connected"}
    row = db.select("repository_connections", installation_id=connected.installation["id"])[0]
    assert (row["workspace_id"], row["id"]) == (connected.workspace, connected.connection["id"])
    assert connected.admin.connections(connected.workspace)[0]["id"] == connected.connection["id"]


def test_concurrent_claims_of_one_installation_succeed_once(person, github, db):
    """DB-05: two workspaces racing to link the same installation — the database's
    unique constraint must let exactly one claim win, not both."""
    installation = github.install("web-app", owned=True)
    admin_a, admin_b = person("AdminA"), person("AdminB")
    workspace_a = admin_a.new_workspace("Alpha")
    workspace_b = admin_b.new_workspace("Beta")
    # Each admin authorizes while the installation is still unclaimed.
    query_a = github_returns(admin_a.api, admin_a.start_connect(workspace_a), installation["id"])
    query_b = github_returns(admin_b.api, admin_b.start_connect(workspace_b), installation["id"])

    barrier = threading.Barrier(2)

    def finish(admin, workspace, query):
        barrier.wait()  # both link requests hit the API at the same instant
        return admin.finish_connect(workspace, query), admin, workspace

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(finish, admin_a, workspace_a, query_a)
        second = pool.submit(finish, admin_b, workspace_b, query_b)
        by_status = sorted([first.result(), second.result()], key=lambda item: item[0].status_code)

    (winner_response, winner, winner_workspace), (loser_response, loser, loser_workspace) = (
        by_status
    )
    assert (winner_response.status_code, loser_response.status_code) == (201, 409), by_status
    assert "already connected" in loser_response.json()["detail"].lower()

    # Exactly one row exists, and it still belongs to the workspace that won.
    rows = db.select("repository_connections", installation_id=installation["id"])
    assert len(rows) == 1
    assert rows[0]["workspace_id"] == winner_workspace
    assert db.select("repository_connections", workspace_id=loser_workspace) == []
    assert [connection["id"] for connection in winner.connections(winner_workspace)] == [
        rows[0]["id"]
    ]


def test_two_accounts_linked_at_once_leave_the_workspace_with_one(team, github, db):
    """Two tabs, two account choices, submitted together: the database decides, not an earlier read."""
    installations = [github.install("web-app", owned=True), github.install("api", owned=True)]
    queries = [
        github_returns(team.admin.api, team.admin.start_connect(team.workspace), item["id"])
        for item in installations
    ]
    barrier = threading.Barrier(2)

    def finish(query):
        barrier.wait()
        return team.admin.finish_connect(team.workspace, query)

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(finish, queries))

    assert sorted(response.status_code for response in responses) == [201, 409], responses
    assert len(db.select("repository_connections", workspace_id=team.workspace)) == 1


def test_a_reinstalled_account_replaces_its_own_row_in_a_workspace_that_holds_two(
    connected, person, github, db
):
    """Such workspaces predate the one-account rule; a missed uninstall must not force a disconnect."""
    elsewhere = person("Elsewhere").new_workspace("Elsewhere")

    def seed(workspace, installation):
        added = db.insert(
            "repository_connections",
            {
                "workspace_id": workspace,
                "provider": "github",
                "installation_id": installation["id"],
                "account_login": "second-org",
                "account_type": "Organization",
            },
        )
        assert added.is_success, added.text

    stale = github.install("old-api", login="second-org", owned=True)
    seed(connected.workspace, stale)
    # Another workspace's installation of an account with the same name.
    seed(elsewhere, github.install("theirs", login="second-org", owned=True))

    def everyone_else():
        """The other account's connection, imports and pull requests, and the other workspace's row."""
        [kept] = db.select("repository_connections", installation_id=connected.installation["id"])
        return (
            kept,
            db.select("repositories", connection_id=kept["id"]),
            titles(connected.admin, connected.workspace),
            db.select("repository_connections", workspace_id=elsewhere),
        )

    before = everyone_else()
    assert before[1] and before[2] == ["First", "Second"]
    new = github.install("new-api", login="Second-Org", owned=True)

    connected.admin.connect(connected.workspace, new)

    assert everyone_else() == before
    rows = db.select("repository_connections", workspace_id=connected.workspace)
    assert sorted(row["installation_id"] for row in rows) == sorted(
        [connected.installation["id"], new["id"]]
    )


def test_an_owner_who_transfers_ownership_while_on_github_is_refused(connected, installation):
    membership = connected.admin.membership_in(connected.workspace, connected.member)
    connected.admin.members(
        "set-role", connected.workspace, memberId=membership["id"], role="security_admin"
    )
    state = connected.admin.start_connect(connected.workspace)
    # Ownership moves on while the owner is away on GitHub.
    transferred = connected.admin.members(
        "transfer-ownership", connected.workspace, memberId=membership["id"]
    )
    assert transferred.status_code == 200, transferred.text

    assert github_returns(connected.admin.api, state, installation["id"]) == {
        "github": "error",
        "reason": "not_admin",
    }


def test_a_forged_state_connects_nothing(api, installation):
    assert github_returns(api, "forged", installation["id"]) == {
        "github": "error",
        "reason": "invalid_state",
    }


def test_a_failed_first_import_is_reported_on_the_connection(team, installation, github):
    github.failing = {"/installation/repositories"}
    query = github_returns(
        team.admin.api, team.admin.start_connect(team.workspace), installation["id"]
    )
    # The visibility check on the way back needs the repository list, so this is refused up front.
    assert query == {"github": "error", "reason": "github_error"}

    github.failing = set()
    query = github_returns(
        team.admin.api, team.admin.start_connect(team.workspace), installation["id"]
    )
    github.failing = {"/installation/repositories"}
    assert team.admin.finish_connect(team.workspace, query).status_code == 201

    assert "unexpected error" in team.admin.connections(team.workspace)[0]["syncError"]


def test_sync_picks_up_what_changed_on_github(connected, github):
    installation, path = (
        connected.installation,
        f"/repository-connections/{connected.connection['id']}/sync",
    )
    full_name = f"{installation['login']}/web-app"
    github.pulls[full_name][1].update(state="closed", merged_at="2026-02-01T00:00:00Z")
    github.open_pull(installation, "web-app", 3, title="Third")
    installation["repositories"].append(
        data.repository(
            installation["repositories"][0]["id"] + 1, "new-repo", installation["login"]
        )
    )

    response = connected.admin.post(path, connected.workspace)

    assert response.status_code == 200, response.text
    assert titles(connected.admin, connected.workspace) == ["Second", "Third"]
    assert titles(connected.admin, connected.workspace, "merged") == ["First"]
    # A repository that appears later waits to be linked.
    assert {repo["name"]: repo["isLinked"] for repo in response.json()["repositories"]}[
        "new-repo"
    ] is False


def test_unlinking_removes_imports_and_linking_restores_them(connected):
    repositories = {repo["name"]: repo["id"] for repo in connected.connection["repositories"]}
    path = f"/repository-connections/{connected.connection['id']}/linked-repositories"

    assert (
        connected.admin.put(
            path, connected.workspace, json={"repositoryIds": [repositories["api"]]}
        ).status_code
        == 200
    )
    assert titles(connected.admin, connected.workspace) == ["Second"]

    connected.admin.put(
        path, connected.workspace, json={"repositoryIds": list(repositories.values())}
    )
    assert titles(connected.admin, connected.workspace) == ["First", "Second"]

    unknown = connected.admin.put(
        path, connected.workspace, json={"repositoryIds": [str(uuid.uuid4())]}
    )
    assert unknown.status_code == 422


def test_members_read_and_admins_disconnect(connected, db):
    assert connected.member.connections(connected.workspace)[0]["id"] == connected.connection["id"]

    assert (
        connected.admin.delete(
            f"/repository-connections/{connected.connection['id']}", connected.workspace
        ).status_code
        == 204
    )

    for table in ("repository_connections", "merge_requests", "merge_request_files"):
        assert db.select(table, workspace_id=connected.workspace) == []
    # The repository records stay, disconnected, for their scan and review history.
    rows = db.select("repositories", workspace_id=connected.workspace)
    assert [row["connection_id"] for row in rows] == [None, None]


# --- webhooks ---


def event(team, action="opened", number=3, name="web-app", **extra) -> dict:
    repository = next(item for item in team.installation["repositories"] if item["name"] == name)
    return {
        "action": action,
        "installation": {"id": team.installation["id"]},
        "repository": {"id": repository["id"]},
        "number": number,
        **extra,
    }


def outcome(db, delivery: str) -> str:
    return db.select("provider_webhook_deliveries", delivery_id=delivery)[0]["outcome"]


def test_a_pull_request_webhook_imports_it_once(connected, github, db):
    github.open_pull(connected.installation, "web-app", 3, title="From webhook")
    delivery = str(uuid.uuid4())

    first = send_webhook(connected.admin.api, "pull_request", event(connected), delivery)
    assert (first.status_code, first.json()) == (202, {"status": "accepted"})
    assert "From webhook" in titles(connected.member, connected.workspace)
    assert outcome(db, delivery) == "processed"

    github.pulls[f"{connected.installation['login']}/web-app"][3]["title"] = "Changed"
    replay = send_webhook(connected.admin.api, "pull_request", event(connected), delivery)

    assert replay.json() == {"status": "duplicate"}
    assert "Changed" not in titles(connected.member, connected.workspace)
    assert len(db.select("provider_webhook_deliveries", delivery_id=delivery)) == 1


def test_a_wrongly_signed_webhook_stores_nothing(connected, db):
    delivery = str(uuid.uuid4())

    response = send_webhook(
        connected.admin.api, "pull_request", event(connected), delivery, secret="guess"
    )

    assert response.status_code == 401
    assert db.select("provider_webhook_deliveries", delivery_id=delivery) == []


def test_events_that_are_not_followed_are_recorded_and_ignored(connected, db):
    repositories = {repo["name"]: repo["id"] for repo in connected.connection["repositories"]}
    connected.admin.put(
        f"/repository-connections/{connected.connection['id']}/linked-repositories",
        connected.workspace,
        json={"repositoryIds": [repositories["api"]]},
    )
    unfollowed, unlinked, stranger = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())

    assert send_webhook(
        connected.admin.api, "pull_request", event(connected, "labeled"), unfollowed
    ).json() == {"status": "ignored"}
    send_webhook(connected.admin.api, "pull_request", event(connected), unlinked)
    # The App is public: an installation no workspace linked is answered, imported nowhere and not stored.
    assert send_webhook(
        connected.admin.api,
        "pull_request",
        {**event(connected), "installation": {"id": 1}},
        stranger,
    ).json() == {"status": "ignored"}

    assert [outcome(db, delivery) for delivery in (unfollowed, unlinked)] == ["ignored"] * 2
    assert db.select("provider_webhook_deliveries", delivery_id=stranger) == []
    assert titles(connected.admin, connected.workspace) == ["Second"]


def test_a_webhook_that_fails_on_github_is_marked_failed(connected, db):
    delivery = str(uuid.uuid4())

    send_webhook(connected.admin.api, "pull_request", event(connected, number=404), delivery)

    assert outcome(db, delivery) == "failed"


@pytest.mark.parametrize(("action", "status"), [("suspend", "suspended"), ("unsuspend", "active")])
def test_installation_suspension_is_mirrored(connected, db, action, status):
    send_webhook(
        connected.admin.api,
        "installation",
        {"action": action, "installation": {"id": connected.installation["id"]}},
    )

    assert db.select("repository_connections", id=connected.connection["id"])[0]["status"] == status


def test_a_suspended_connection_cannot_be_synced(connected):
    send_webhook(
        connected.admin.api,
        "installation",
        {"action": "suspend", "installation": {"id": connected.installation["id"]}},
    )

    assert (
        connected.admin.post(
            f"/repository-connections/{connected.connection['id']}/sync", connected.workspace
        ).status_code
        == 409
    )


def test_uninstalling_removes_the_connection(connected, db):
    send_webhook(
        connected.admin.api,
        "installation",
        {"action": "deleted", "installation": {"id": connected.installation["id"]}},
    )

    assert db.select("repository_connections", workspace_id=connected.workspace) == []
    assert titles(connected.admin, connected.workspace) == []


def test_repository_selection_changes_resync(connected):
    installation = connected.installation
    installation["repositories"] = [
        item for item in installation["repositories"] if item["name"] != "api"
    ]

    send_webhook(
        connected.admin.api,
        "installation_repositories",
        {"action": "removed", "installation": {"id": installation["id"]}},
    )

    assert [
        repo["name"] for repo in connected.admin.connections(connected.workspace)[0]["repositories"]
    ] == ["web-app"]
