"""Reading what a disconnected repository kept, and what came back after a reconnect."""

import pytest

from tests.integration.test_disconnected_repositories import (
    World,
    disconnect,
    ok,
    reconnect,
    remove_from_installation,
    scan,
    world,  # noqa: F401
)
from tests.integration.test_github_connect import connected, installation  # noqa: F401

DECIDERS = ("owner", "security_admin")
ROLES = (*DECIDERS, "reviewer")


def as_role(world: World, role: str):  # noqa: F811
    """The workspace member who holds this role. The second member starts as a reviewer."""
    if role == "owner":
        return world.team.admin
    if role == "security_admin":
        membership = world.team.admin.membership_in(world.workspace, world.team.member)
        ok(
            world.team.admin.members(
                "set-role", world.workspace, memberId=membership["id"], role="security_admin"
            )
        )
    return world.team.member


def add_scan(world: World, run_id: int, pr: int, verdict: str = "review", repo=None) -> dict:  # noqa: F811
    [row] = world.db.select("repositories", id=repo or world.repo)
    scan(world.db, row, run_id=run_id, head=f"{run_id:040x}", pr=pr, verdict=verdict)
    [run] = world.db.select("scan_runs", repository_id=row["id"], provider_run_id=run_id)
    return run


def disconnected_list(person, workspace: str):
    return person.get("/repositories/disconnected", workspace)


def history_of(world: World, person, **params):  # noqa: F811
    return person.get(f"/repositories/{world.repo}/scans", world.workspace, params=params)


def totals_of(world: World, person) -> dict:  # noqa: F811
    return ok(person.get(f"/repositories/{world.repo}/scans/counts", world.workspace))


@pytest.mark.parametrize("role", ROLES)
def test_disconnected_repositories_are_listed_with_what_they_kept(world, role):  # noqa: F811
    person = as_role(world, role)
    add_scan(world, 21, pr=2)
    login = world.team.installation["login"]
    assert ok(disconnected_list(person, world.workspace)) == []

    disconnect(world)

    # api was never followed and has no scans, so there is nothing to say about it.
    [item] = ok(disconnected_list(person, world.workspace))
    [row] = world.db.select("repositories", id=world.repo)
    assert item.pop("disconnected_at").startswith(row["disconnected_at"][:19])
    sees_reviews = role in DECIDERS
    assert item == {
        "id": world.repo,
        "name": "web-app",
        "full_name": f"{login}/web-app",
        "account_login": login,
        "disconnected_reason": "account_disconnected",
        "scan_count": 2,
        "review_count": 2 if sees_reviews else None,
        "open_review_count": 1 if sees_reviews else None,
    }


def test_a_removed_repository_and_one_without_scans_are_listed_too(world):  # noqa: F811
    ok(world.db.update("repositories", {"is_linked": True}, id=world.api_repo))
    remove_from_installation(world)
    disconnect(world)

    items = ok(disconnected_list(world.team.admin, world.workspace))

    # Newest first: web-app left the installation before the account was disconnected.
    assert [(item["name"], item["disconnected_reason"], item["scan_count"]) for item in items] == [
        ("api", "account_disconnected", 0),
        ("web-app", "repository_removed", 1),
    ]


@pytest.mark.parametrize("role", ROLES)
def test_each_connection_says_how_many_reviews_are_open(world, role):  # noqa: F811
    person = as_role(world, role)
    add_scan(world, 21, pr=2)
    add_scan(world, 22, pr=3)

    [connection] = person.connections(world.workspace)

    assert connection["openReviewCount"] == (2 if role in DECIDERS else None)
    assert all(repo["lastGap"] is None for repo in connection["repositories"])


@pytest.mark.parametrize("connected_again", [False, True])
@pytest.mark.parametrize("role", ROLES)
def test_history_shows_titles_and_each_scans_review(world, role, connected_again):  # noqa: F811
    person = as_role(world, role)
    open_run = add_scan(world, 21, pr=2)
    allowed = add_scan(world, 22, pr=3, verdict="allow")
    disconnect(world)
    if connected_again:
        reconnect(world, world.team.installation)

    items = ok(history_of(world, person))

    assert [item["id"] for item in items] == [allowed["id"], open_run["id"], world.scan["id"]]
    assert items[2]["pr_title"] == "First"
    if role == "reviewer":
        assert [item["review"] for item in items] == [None, None, None]
        assert totals_of(world, person) == {"total": 3, "open": None, "completed": None}
        for outcome in ("open", "completed"):
            assert history_of(world, person, outcome=outcome).status_code == 403
        return
    assert items[0]["review"] is None
    assert items[1]["review"]["decision"] is None
    decided = items[2]["review"]
    assert (
        decided["review_id"],
        decided["decision"],
        decided["severity"],
        decided["decided_by"],
    ) == (
        world.review["id"],
        "risky",
        "high",
        world.team.admin.id,
    )
    assert totals_of(world, person) == {"total": 3, "open": 1, "completed": 1}
    assert [item["id"] for item in ok(history_of(world, person, outcome="open"))] == [
        open_run["id"]
    ]
    assert [item["id"] for item in ok(history_of(world, person, outcome="completed"))] == [
        world.scan["id"]
    ]


def test_history_comes_25_at_a_time(world):  # noqa: F811
    for number in range(30):
        add_scan(world, 100 + number, pr=100 + number, verdict="allow")
    disconnect(world)

    first = ok(history_of(world, world.team.member))
    rest = ok(history_of(world, world.team.member, offset=25))

    assert [len(first), len(rest)] == [25, 6]
    assert first[0]["provider_run_id"] == 129 and rest[-1]["id"] == world.scan["id"]
    assert totals_of(world, world.team.member)["total"] == 31


@pytest.mark.parametrize("role", ROLES)
def test_one_scan_reads_with_its_repository(world, role):  # noqa: F811
    person = as_role(world, role)
    path = f"/scans/{world.scan['id']}"
    connected_read = ok(person.get(path, world.workspace))
    assert connected_read["repository"]["disconnected_at"] is None

    disconnect(world)

    item = ok(person.get(path, world.workspace))
    assert (item["id"], item["pr_number"], item["pr_title"]) == (world.scan["id"], 1, "First")
    repository = item["repository"]
    assert repository["disconnected_at"] is not None
    assert (repository["id"], repository["name"], repository["disconnected_reason"]) == (
        world.repo,
        "web-app",
        "account_disconnected",
    )
    assert repository["account_login"] == world.team.installation["login"]
    assert (item["review"] is None) == (role == "reviewer")


@pytest.mark.parametrize("role", DECIDERS)
def test_a_review_says_since_when_its_repository_is_disconnected(world, role):  # noqa: F811
    person = as_role(world, role)
    path = f"{world.base}/{world.review['id']}"
    assert ok(person.get(path))["repository_disconnected_at"] is None

    disconnect(world)

    review = ok(person.get(path))
    assert review["repository_disconnected_at"] is not None
    assert review["pr_title"] == "First"
    [listed] = ok(person.get(world.base, params={"status": "completed"}))
    assert listed["repository_disconnected_at"] == review["repository_disconnected_at"]


@pytest.mark.parametrize("role", ROLES)
def test_a_reconnect_says_what_came_back_and_when_the_gap_was(world, role):  # noqa: F811
    person = as_role(world, role)
    add_scan(world, 21, pr=2)
    disconnect(world)
    [gone] = world.db.select("repositories", id=world.repo)

    reconnect(world, world.team.installation)
    # Recorded after the gap, so it is new rather than something that came back.
    add_scan(world, 23, pr=4)

    assert ok(disconnected_list(person, world.workspace)) == []
    [connection] = person.connections(world.workspace)
    repos = {repo["name"]: repo for repo in connection["repositories"]}
    gap = repos["web-app"]["lastGap"]
    [row] = world.db.select("repositories", id=world.repo)
    assert gap.pop("startedAt").startswith(gone["disconnected_at"][:19])
    assert gap.pop("endedAt").startswith(row["last_gap_ended_at"][:19])
    sees_reviews = role in DECIDERS
    assert gap == {
        "scanCount": 2,
        "reviewCount": 2 if sees_reviews else None,
        "openReviewCount": 1 if sees_reviews else None,
    }
    assert repos["api"]["lastGap"]["scanCount"] == 0


def test_another_workspace_reads_none_of_it(world, person):  # noqa: F811
    disconnect(world)
    stranger = person("Stranger")
    theirs = stranger.new_workspace("Elsewhere")
    mine = f"/repositories/{world.repo}/scans"

    assert ok(disconnected_list(stranger, theirs)) == []
    assert disconnected_list(stranger, world.workspace).status_code == 403
    for path in (mine, f"{mine}/counts", f"/scans/{world.scan['id']}"):
        assert stranger.get(path, theirs).status_code == 404, path
        assert stranger.get(path, world.workspace).status_code == 403, path
    counts = stranger.rest.rpc("repository_history_counts", {"p_workspace_id": world.workspace})
    assert ok(counts) == []


def test_the_database_gives_a_reviewer_no_review_counts(world):  # noqa: F811
    params = {"p_workspace_id": world.workspace}

    [owners] = ok(world.team.admin.rest.rpc("repository_history_counts", params))
    [reviewers] = ok(world.team.member.rest.rpc("repository_history_counts", params))

    assert (owners["scan_count"], owners["review_count"]) == (1, 1)
    assert (reviewers["scan_count"], reviewers["review_count"]) == (1, 0)


def test_a_replaced_review_counts_only_if_it_was_decided(world):  # noqa: F811
    owner = world.team.admin
    undecided = add_scan(world, 21, pr=2)
    # Newer clean scans replace both reviews: the fixture's decided one and the undecided one.
    add_scan(world, 22, pr=2, verdict="allow")
    add_scan(world, 23, pr=1, verdict="allow")
    disconnect(world)

    by_id = {item["id"]: item["review"] for item in ok(history_of(world, owner))}

    assert by_id[undecided["id"]] is None
    assert by_id[world.scan["id"]]["decision"] == "risky"
    assert totals_of(world, owner) == {"total": 4, "open": 0, "completed": 1}
    assert ok(history_of(world, owner, outcome="open")) == []
    [item] = ok(disconnected_list(owner, world.workspace))
    assert (item["review_count"], item["open_review_count"]) == (1, 0)


def test_a_scan_from_before_its_pull_request_opened_still_says_so(world):  # noqa: F811
    run = world.scan
    ok(
        world.db.update(
            "merge_requests",
            {"provider_created_at": "2099-01-01T00:00:00+00:00"},
            repository_id=world.repo,
        )
    )
    ok(
        world.db.update(
            "scan_runs",
            {
                "authority": "advisory",
                "advisory_reason": "base_changed",
                "is_current_trusted": False,
                "started_at": "2026-12-20T00:00:00+00:00",
            },
            id=run["id"],
        )
    )
    person = world.team.admin
    shown = ok(history_of(world, person))
    assert [item["advisory_reason"] for item in shown] == ["opened_after_scan"]

    disconnect(world)

    [item] = ok(history_of(world, person))
    assert item["advisory_reason"] == "opened_after_scan"
    one = ok(person.get(f"/scans/{run['id']}", world.workspace))
    assert one["advisory_reason"] == "opened_after_scan"
    # Only the words come from the saved time: the scan is as untrusted as before.
    [row] = world.db.select("scan_runs", id=run["id"])
    assert (row["authority"], row["advisory_reason"], row["is_current_trusted"]) == (
        "advisory",
        "base_changed",
        False,
    )
