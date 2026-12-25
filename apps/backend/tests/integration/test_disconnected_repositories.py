"""Losing GitHub access keeps a repository's scans and reviews, read-only, until it comes back."""

import base64
import re
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import pytest

from policydesk_api.integrations.github import GitHubUnavailable, parse_repository
from policydesk_api.services import repository_sync, scan_import
from policydesk_api.services.scanner_setup_files import render_workflow
from tests.integration.conftest import github_returns, send_webhook
from tests.integration.test_github_connect import connected, installation  # noqa: F401
from tests.support import github_data as data
from tests.support.fake_github import unique_id

DISCONNECTED = "This repository is disconnected from GitHub"
HISTORY = (
    "scan_runs",
    "scan_files",
    "scan_findings",
    "scan_reviews",
    "scan_review_events",
    "repository_scanner_settings",
)


@dataclass
class World:
    team: object
    github: object
    db: object
    workspace: str
    repo: str
    api_repo: str
    github_id: int
    review: dict
    scan: dict
    finding_scan: str

    @property
    def base(self) -> str:
        return f"/workspaces/{self.workspace}/scan-reviews"


def ok(response):
    assert response.is_success, f"{response.status_code} {response.text}"
    return response.json() if response.content else None


def scan(db, repo_row: dict, *, run_id: int, head: str, pr: int, verdict="review") -> None:
    ok(
        db.rpc(
            "store_scan_attempt",
            {
                "p_connection_id": repo_row["connection_id"],
                "p_files": [{"path": "SKILL.md", "sha256": "b" * 64}],
                "p_findings": [
                    {
                        "path": "SKILL.md",
                        "line_start": 1,
                        "line_end": 2,
                        "rule_id": "prompt-injection",
                        "severity": "high",
                        "level": "warning",
                        "message": "Instruction override",
                        "evidence": "ignore previous instructions",
                        "truncated": False,
                    }
                ],
                "p_run": {
                    "workspace_id": repo_row["workspace_id"],
                    "repository_id": repo_row["id"],
                    "provider_run_id": run_id,
                    "run_attempt": 1,
                    "pr_number": pr,
                    "head_sha": head,
                    "event_name": "pull_request",
                    "workflow_path": ".github/workflows/skillscan.yml",
                    "source": "webhook",
                    "authority": "trusted",
                    "status": "completed",
                    "verdict": verdict,
                    "content_hash": "c" * 64,
                    "policy_version": "1",
                    "severity_counts": {"high": 1},
                    "category_counts": {"prompt-injection": 1, "scanner": 0},
                    "scanner_version": "1.4.0",
                    "rulepack_version": "1",
                    "completed_at": "2026-12-22T00:00:00Z",
                },
            },
        )
    )


def decision(world: World, **changes) -> dict:
    return {
        "p_workspace_id": world.workspace,
        "p_review_id": world.review["id"],
        "p_scan_run_id": world.review["scan_run_id"],
        "p_decision": "risky",
        "p_risk_type_keys": [risk_key(world.team, world.workspace)],
        "p_severity": "high",
        "p_reason": "It overrides instructions.",
        "p_revision": world.review["revision"],
    } | changes


def risk_key(team, workspace: str) -> str:
    catalogue = ok(team.admin.get(f"/workspaces/{workspace}/scan-risk-types"))
    return catalogue["types"][0]["key"]


@pytest.fixture
def world(connected, github, db):  # noqa: F811
    """A connected workspace whose web-app has a scan, a decided review and work still queued."""
    repos = {repo["name"]: repo["id"] for repo in connected.connection["repositories"]}
    workspace, repo = connected.workspace, repos["web-app"]
    ok(
        connected.admin.put(
            f"/repository-connections/{connected.connection['id']}/linked-repositories",
            workspace,
            json={"repositoryIds": [repo]},
        )
    )
    full_name = f"{connected.installation['login']}/web-app"
    github.pulls[full_name][1]["head"]["sha"] = "a" * 40
    ok(db.update("merge_requests", {"head_sha": "a" * 40}, repository_id=repo))
    [row] = db.select("repositories", id=repo)
    [pull] = db.select("merge_requests", repository_id=repo)
    scan(db, row, run_id=11, head=pull["head_sha"], pr=pull["number"])
    ok(
        db.insert(
            "scan_pull_authors",
            {"repository_id": repo, "pr_number": pull["number"], "author_id": 9000},
        )
    )
    ok(
        connected.admin.rest.insert(
            "repository_scanner_settings", {"repository_id": repo, "check_name": "skills"}
        )
    )
    ok(
        db.insert(
            "scanner_setup_requests",
            {
                "workspace_id": workspace,
                "repository_id": repo,
                "branch": "zentra/setup",
                "scanner_version": "4f5514d",
                "mode": "pr",
            },
        )
    )
    ok(
        db.insert(
            "scan_reconciliation_claims",
            {
                "repository_id": repo,
                "workspace_id": workspace,
                "head_sha": pull["head_sha"],
                "claimed_at": "2026-12-22T00:00:00Z",
            },
        )
    )
    [review] = db.select("scan_reviews", repository_id=repo)
    [run] = db.select("scan_runs", repository_id=repo)
    result = World(
        connected,
        github,
        db,
        workspace,
        repo,
        repos["api"],
        row["provider_repository_id"],
        review,
        run,
        run["id"],
    )
    result.review = ok(connected.admin.rest.rpc("save_scan_review_decision", decision(result)))
    return result


def history(world: World, repo: str) -> dict:
    """Every record kept about a repository, without the columns that follow the connection."""
    db = world.db
    runs = db.select("scan_runs", repository_id=repo)
    reviews = db.select("scan_reviews", repository_id=repo)
    # The title and opening time are saved when the pull request copy goes, so checked on their own.
    return {
        "runs": [
            {**run, "merge_request_id": None, "pr_title": None, "pr_opened_at": None}
            for run in runs
        ],
        "files": [row for run in runs for row in db.select("scan_files", scan_run_id=run["id"])],
        "findings": [
            row for run in runs for row in db.select("scan_findings", scan_run_id=run["id"])
        ],
        "reviews": [
            {
                key: value
                for key, value in review.items()
                if not key.startswith("github_") and key != "pr_title"
            }
            for review in reviews
        ],
        "events": [
            row
            for review in reviews
            for row in db.select("scan_review_events", review_id=review["id"])
        ],
        "settings": db.select(
            "repository_scanner_settings", order="repository_id", repository_id=repo
        ),
    }


def assert_detached(world: World, repo: str) -> None:
    [row] = world.db.select("repositories", id=repo)
    assert (row["connection_id"], row["is_linked"], row["sync_status"]) == (None, False, "idle")
    assert row["disconnected_at"]
    assert world.db.select("merge_requests", repository_id=repo) == []
    assert world.db.select("scanner_setup_requests", repository_id=repo) == []
    assert world.db.select("scan_reconciliation_claims", repository_id=repo, order="head_sha") == []


def disconnect(world: World) -> None:
    ok(
        world.team.admin.delete(
            f"/repository-connections/{world.team.connection['id']}", world.workspace
        )
    )


def uninstall(world: World) -> None:
    send_webhook(
        world.team.admin.api,
        "installation",
        {"action": "deleted", "installation": {"id": world.team.installation["id"]}},
    )


def change_selection(world: World, action: str = "removed") -> None:
    send_webhook(
        world.team.admin.api,
        "installation_repositories",
        {"action": action, "installation": {"id": world.team.installation["id"]}},
    )


def remove_from_installation(world: World) -> dict:
    """GitHub no longer lists web-app for the installation: removed there, or moved away."""
    repositories = world.team.installation["repositories"]
    [removed] = [item for item in repositories if item["id"] == world.github_id]
    repositories.remove(removed)
    change_selection(world)
    return removed


def saved_titles(world: World) -> set:
    return {
        row["pr_title"]
        for table in ("scan_runs", "scan_reviews")
        for row in world.db.select(table, repository_id=world.repo)
    }


@pytest.mark.parametrize(
    ("leave", "reason"),
    [
        (disconnect, "account_disconnected"),
        (uninstall, "account_disconnected"),
        (remove_from_installation, "repository_removed"),
    ],
)
def test_losing_access_keeps_the_history_and_stops_the_work(world, leave, reason):
    db = world.db
    before = history(world, world.repo)
    assert all(before.values()), before
    [pull] = db.select("merge_requests", repository_id=world.repo)
    assert db.select("scan_reviews", id=world.review["id"])[0]["github_state"] == "pending"

    leave(world)

    # Only the pull request copies go; their titles stay with the scans and reviews.
    assert_detached(world, world.repo)
    assert db.select("merge_request_files", merge_request_id=pull["id"]) == []
    assert history(world, world.repo) == before
    assert saved_titles(world) == {"First"}
    [row] = db.select("repositories", id=world.repo)
    assert (row["disconnected_reason"], row["account_login"]) == (
        reason,
        world.team.installation["login"],
    )
    # Queued checks and decisions are never sent.
    [review] = db.select("scan_reviews", id=world.review["id"])
    assert (review["github_state"], review["github_code"]) == ("failed", "not_connected")
    [check] = db.select("scan_check_deliveries", order="scan_run_id", repository_id=world.repo)
    assert check["state"] == "failed"
    claim = "11111111-1111-1111-1111-111111111111"
    assert not ok(
        db.rpc("claim_scan_review_delivery", {"p_review_id": world.review["id"], "p_claim": claim})
    )
    assert not ok(db.rpc("claim_scan_check", {"p_scan_run_id": world.scan["id"], "p_claim": claim}))
    # Still readable by the people who could read it.
    owner = world.team.admin
    assert ok(owner.get(f"{world.base}/{world.review['id']}"))["decision"] == "risky"
    assert ok(owner.get(f"/repositories/{world.repo}/scans", world.workspace))
    assert ok(owner.get(f"/scans/{world.scan['id']}/findings", world.workspace))
    assert ok(owner.get(f"{world.base}/{world.review['id']}/events"))
    if leave is remove_from_installation:
        # A late webhook for it imports nothing.
        send_webhook(
            owner.api,
            "pull_request",
            {
                "action": "opened",
                "installation": {"id": world.team.installation["id"]},
                "repository": {"id": world.github_id},
                "number": 1,
            },
        )
        assert_detached(world, world.repo)


def test_titles_survive_when_the_repository_was_unticked_before_the_disconnect(world):
    ok(
        world.team.admin.put(
            f"/repository-connections/{world.team.connection['id']}/linked-repositories",
            world.workspace,
            json={"repositoryIds": []},
        )
    )

    disconnect(world)

    assert saved_titles(world) == {"First"}


def test_an_on_hold_review_does_not_count_against_its_assignee(world):
    owner, other, db = world.team.admin, world.team.member, world.db
    row = owner.membership_in(world.workspace, other)
    ok(owner.members("set-role", world.workspace, memberId=row["id"], role="security_admin"))
    ok(db.update("repositories", {"is_linked": True}, id=world.api_repo))
    [web] = db.select("repositories", id=world.repo)
    [api] = db.select("repositories", id=world.api_repo)

    def review_for(repo: dict, run_id: int, pr: int) -> dict:
        scan(db, repo, run_id=run_id, head=f"{run_id:040x}", pr=pr)
        [item] = db.select("scan_reviews", repository_id=repo["id"], pr_number=pr)
        return item

    for run_id, pr, repo, person in ((21, 5, web, owner), (22, 6, web, owner), (23, 7, api, other)):
        item = review_for(repo, run_id, pr)
        ok(owner.put(f"{world.base}/{item['id']}/assignee", json={"user_id": person.id}))

    remove_from_installation(world)

    # The owner's two reviews are on hold, so the owner has the lighter load.
    assert review_for(api, 24, 8)["assignee_id"] == owner.id


def reconnect(world: World, account: dict) -> dict:
    return world.team.admin.connect(world.workspace, account)


def reinstall(world: World) -> dict:
    """The same account and repositories under a new installation id."""
    old = world.team.installation
    del world.github.installations[old["id"]]
    new = world.github.install(login=old["login"], owned=True)
    new["repositories"] = old["repositories"]
    world.team.installation = new
    return new


def assert_back(world: World, connection: dict, before: dict) -> None:
    repos = {repo["name"]: repo for repo in connection["repositories"]}
    assert (repos["web-app"]["id"], repos["web-app"]["isLinked"]) == (world.repo, True)
    assert (repos["api"]["id"], repos["api"]["isLinked"]) == (world.api_repo, False)
    [row] = world.db.select("repositories", id=world.repo)
    assert (row["connection_id"], row["disconnected_at"]) == (connection["id"], None)
    assert history(world, world.repo) == before
    # Open pull requests are imported again and the old scans attach to them.
    [pull] = world.db.select("merge_requests", repository_id=world.repo)
    assert world.db.select("scan_runs", id=world.scan["id"])[0]["merge_request_id"] == pull["id"]


@pytest.mark.parametrize("leave", [disconnect, uninstall])
def test_reconnecting_brings_back_the_same_rows_and_link_choices(world, leave):
    before = history(world, world.repo)
    leave(world)
    [gone] = world.db.select("repositories", id=world.repo)

    connection = reconnect(world, reinstall(world))

    assert_back(world, connection, before)
    [row] = world.db.select("repositories", id=world.repo)
    assert row["disconnected_reason"] is None
    assert row["last_gap_started_at"] == gone["disconnected_at"]
    assert row["last_gap_ended_at"] > row["last_gap_started_at"]


def test_a_repository_added_back_to_the_installation_returns_with_its_history(world):
    before = history(world, world.repo)
    removed = remove_from_installation(world)
    assert_detached(world, world.repo)

    world.team.installation["repositories"].append(removed)
    change_selection(world, "added")

    [connection] = world.team.admin.connections(world.workspace)
    assert_back(world, connection, before)


def test_a_reinstall_while_the_webhook_was_missed_keeps_the_history(world):
    before = history(world, world.repo)

    connection = reconnect(world, reinstall(world))

    assert connection["id"] != world.team.connection["id"]
    assert_back(world, connection, before)


def install_for(world: World, *github_ids: int, login: str) -> dict:
    """An installation of another account that now lists these repositories."""
    theirs = world.github.install(login=login, owned=True)
    names = {world.github_id: "web-app"}
    theirs["repositories"] = [
        data.repository(github_id, names[github_id], login) for github_id in github_ids
    ]
    return theirs


def assert_sees_nothing_of(world: World, person, workspace: str) -> None:
    listed = ok(person.get(f"/workspaces/{workspace}/scan-reviews"))
    assert world.review["id"] not in [item["id"] for item in listed]
    assert (
        person.get(f"/workspaces/{workspace}/scan-reviews/{world.review['id']}").status_code == 404
    )
    assert person.get(f"/repositories/{world.repo}/scans", workspace).status_code == 404
    assert person.get(f"/scans/{world.scan['id']}/findings", workspace).status_code == 404
    assert person.get(f"{world.base}/{world.review['id']}").status_code == 403
    assert person.rest.select("repositories", id=world.repo) == []
    assert person.rest.select("scan_runs", id=world.scan["id"]) == []
    assert person.rest.select("scan_findings", scan_run_id=world.scan["id"]) == []
    assert person.rest.select("scan_reviews", id=world.review["id"]) == []
    assert person.rest.select("scan_review_events", review_id=world.review["id"]) == []
    assert (
        person.rest.select(
            "repository_scanner_settings", order="repository_id", repository_id=world.repo
        )
        == []
    )


@pytest.mark.parametrize("first_disconnects", [True, False])
def test_another_workspace_gets_its_own_rows_and_none_of_the_first(
    world, person, first_disconnects
):
    """Also the transfer to another owner when the first account's webhook was missed."""
    before = history(world, world.repo)
    if first_disconnects:
        disconnect(world)
    other = person("Other")
    workspace = other.new_workspace()

    connection = other.connect(workspace, install_for(world, world.github_id, login="new-owner"))

    [repo] = connection["repositories"]
    assert repo["id"] != world.repo
    assert repo["isLinked"]
    assert_detached(world, world.repo)
    [row] = world.db.select("repositories", id=world.repo)
    assert (row["workspace_id"], row["full_name"]) == (
        world.workspace,
        f"{world.team.installation['login']}/web-app",
    )
    assert history(world, world.repo) == before
    assert_sees_nothing_of(world, other, workspace)
    assert history(world, repo["id"])["reviews"] == []


def test_a_repository_that_moves_away_and_back_keeps_each_workspaces_history(world, person):
    before = history(world, world.repo)
    moved = remove_from_installation(world)
    other = person("Other")
    workspace = other.new_workspace()
    theirs = install_for(world, world.github_id, login="new-owner")
    [their_repo] = other.connect(workspace, theirs)["repositories"]
    [row] = world.db.select("repositories", id=their_repo["id"])
    scan(world.db, row, run_id=12, head="d" * 40, pr=9)
    their_history = history(world, their_repo["id"])

    theirs["repositories"] = []
    send_webhook(
        other.api,
        "installation_repositories",
        {"action": "removed", "installation": {"id": theirs["id"]}},
    )
    world.team.installation["repositories"].append(moved)
    change_selection(world, "added")

    [connection] = world.team.admin.connections(world.workspace)
    assert_back(world, connection, before)
    assert_detached(world, their_repo["id"])
    assert history(world, their_repo["id"]) == their_history


@pytest.mark.parametrize("disconnected", [True, False])
def test_deleting_a_workspace_still_leaves_nothing(world, disconnected):
    if disconnected:
        disconnect(world)

    ok(world.db.delete("workspaces", id=world.workspace))

    for table in ("repository_connections", "repositories", "merge_requests", "scan_runs"):
        assert world.db.select(table, workspace_id=world.workspace) == [], table
    for table in ("scan_reviews", "scan_review_events", "scanner_setup_requests"):
        assert world.db.select(table, workspace_id=world.workspace) == [], table
    assert world.db.select("scan_findings", scan_run_id=world.scan["id"]) == []
    assert world.db.select("scan_files", scan_run_id=world.scan["id"]) == []
    for table in ("repository_scanner_settings", "scan_check_deliveries", "scan_pull_authors"):
        assert world.db.select(table, order="repository_id", repository_id=world.repo) == [], table


def refused(response) -> None:
    assert response.status_code == 409, f"{response.status_code} {response.text}"
    assert DISCONNECTED in response.text


def test_nothing_new_is_accepted_for_a_disconnected_repository(world):
    owner, db = world.team.admin, world.db
    disconnect(world)
    review = f"{world.base}/{world.review['id']}"
    body = {
        "decision": "risky",
        "risk_type_keys": [risk_key(world.team, world.workspace)],
        "severity": "low",
        "reason": "Changed my mind.",
        "scan_run_id": world.review["scan_run_id"],
        "revision": world.review["revision"],
    }

    refused(owner.put(f"{review}/decision", json=body))
    refused(owner.post(f"{review}/take"))
    refused(owner.put(f"{review}/assignee", json={"user_id": owner.id}))
    refused(owner.post(f"{review}/github"))
    refused(owner.rest.rpc("save_scan_review_decision", decision(world, p_reason="Direct")))
    assign = {"p_workspace_id": world.workspace, "p_review_id": world.review["id"]}
    refused(owner.rest.rpc("assign_scan_review", {**assign, "p_assignee_id": owner.id}))
    refused(owner.rest.rpc("request_scan_review_delivery", assign))
    assert (
        db.select("scan_reviews", id=world.review["id"])[0]["reason"]
        == "It overrides instructions."
    )

    settings = f"/repositories/{world.repo}/scanner/settings"
    refused(owner.patch(settings, world.workspace, json={"check_name": "other"}))
    refused(
        owner.rest.update(
            "repository_scanner_settings", {"check_name": "other"}, repository_id=world.repo
        )
    )
    refused(
        db.insert(
            "merge_requests",
            {
                "workspace_id": world.workspace,
                "repository_id": world.repo,
                "provider": "github",
                "provider_request_id": 77,
                "number": 77,
                "title": "Late import",
                "html_url": "https://github.com/a/b/pull/77",
                "state": "open",
                "provider_created_at": "2026-12-22T00:00:00Z",
                "provider_updated_at": "2026-12-22T00:00:00Z",
            },
        )
    )
    # A scan that was being imported while the connection went away is not stored.
    [row] = db.select("repositories", id=world.repo)
    scan(db, {**row, "connection_id": world.team.connection["id"]}, run_id=13, head="e" * 40, pr=1)
    assert len(db.select("scan_runs", repository_id=world.repo)) == 1
    assert db.update("repositories", {"is_linked": True}, id=world.repo).status_code == 400

    # No file is read from GitHub.
    file = ok(owner.get(f"{review}/file", params={"path": "SKILL.md"}))
    assert (file["status"], file["content"]) == ("unavailable", None)
    # The record can neither move to another workspace nor be deleted while connected elsewhere.
    elsewhere = owner.new_workspace("Elsewhere")
    assert not db.update("repositories", {"workspace_id": elsewhere}, id=world.repo).is_success
    assert db.select("repositories", id=world.repo)[0]["workspace_id"] == world.workspace


def test_the_deploy_gap_loses_nothing_and_the_next_sync_recovers(world):
    """The API this migration replaces: its save and its cleanup both fail, changing nothing."""
    db = world.db
    before = history(world, world.repo)
    [row] = db.select("repositories", id=world.repo)

    old_save = db.http.post(
        "repositories",
        params={"on_conflict": "provider,provider_repository_id"},
        json={key: row[key] for key in ("workspace_id", "connection_id", "provider", "owner")}
        | {key: row[key] for key in ("provider_repository_id", "name", "full_name", "html_url")},
        headers={"Prefer": "resolution=merge-duplicates"},
    )
    old_cleanup = db.delete("repositories", connection_id=row["connection_id"])

    assert not old_save.is_success, old_save.text
    assert not old_cleanup.is_success, old_cleanup.text
    assert db.select("repositories", id=world.repo) == [row]
    assert history(world, world.repo) == before

    # A reconnect whose import failed leaves the history waiting; the next sync brings it back.
    disconnect(world)
    owner = world.team.admin
    state = owner.start_connect(world.workspace)
    query = github_returns(owner.api, state, world.team.installation["id"])
    # GitHub stops answering after the redirect back, so only the import fails.
    world.github.failing.add("/installation/repositories")
    response = owner.finish_connect(world.workspace, query)
    assert response.status_code == 201, response.text
    [connection] = owner.connections(world.workspace)
    assert connection["syncError"] and connection["repositories"] == []
    assert history(world, world.repo) == before

    world.github.failing.clear()
    synced = ok(
        world.team.admin.post(f"/repository-connections/{connection['id']}/sync", world.workspace)
    )

    assert_back(world, synced, before)


def test_an_open_review_is_on_hold_until_the_repository_returns(world):
    owner = world.team.admin
    [row] = world.db.select("repositories", id=world.api_repo)
    ok(world.db.update("repositories", {"is_linked": True}, id=world.api_repo))
    scan(world.db, row, run_id=14, head="f" * 40, pr=2)
    [open_review] = ok(owner.get(world.base, params={"status": "open"}))

    disconnect(world)

    assert ok(owner.get(world.base, params={"status": "open"})) == []
    completed = ok(owner.get(world.base, params={"status": "completed"}))
    assert [item["id"] for item in completed] == [world.review["id"]]
    assert ok(owner.get(f"{world.base}/{open_review['id']}"))["decision"] is None

    # The pull request has not moved: it is imported again at the commit that was scanned.
    api = f"{world.team.installation['login']}/api"
    world.github.pulls[api][2]["head"]["sha"] = "f" * 40
    reconnect(world, world.team.installation)

    [back] = ok(owner.get(world.base, params={"status": "open"}))
    assert (back["id"], back["assignee_id"]) == (open_review["id"], open_review["assignee_id"])


def test_a_stale_sync_leaves_the_next_owner_of_the_installation_alone(world):
    """The nightly job reads every connection first; one can be gone by the time it is synced."""
    owner, db = world.team.admin, world.db
    [stale] = db.select("repository_connections", id=world.team.connection["id"])
    disconnect(world)
    theirs = owner.new_workspace("Next owner")
    owner.connect(theirs, world.team.installation)
    before = db.select("repositories", workspace_id=theirs, order="name")
    assert before and all(row["connection_id"] for row in before)

    repository_sync.sync_connection(stale)

    assert db.select("repositories", workspace_id=theirs, order="name") == before


@pytest.mark.parametrize("github_answers", [True, False])
def test_a_sync_that_listed_a_repository_before_it_moved_asks_again(
    world, person, monkeypatch, github_answers
):
    """Finding C: the listing is old by the time it is saved, and another workspace has the repository."""
    [mine] = world.db.select("repository_connections", id=world.team.connection["id"])
    moved = remove_from_installation(world)
    other = person("Other")
    workspace = other.new_workspace()
    theirs = install_for(world, world.github_id, login="new-owner")
    [their_repo] = other.connect(workspace, theirs)["repositories"]

    app = repository_sync.get_github_app()
    listing, asked = app.list_installation_repositories, []

    def stale_first(installation_id):
        asked.append(installation_id)
        if len(asked) == 1:
            return [*listing(installation_id), parse_repository(moved)]
        if not github_answers:
            raise GitHubUnavailable("GitHub could not be reached.")
        return listing(installation_id)

    monkeypatch.setattr(app, "list_installation_repositories", stale_first)

    repository_sync.sync_connection(mine)

    assert len(asked) == 2
    [row] = world.db.select("repositories", id=their_repo["id"])
    assert row["connection_id"] and row["disconnected_at"] is None
    assert_detached(world, world.repo)


def test_reconnecting_does_not_rewrite_the_history_of_a_closed_pull_request(world):
    db = world.db
    [row] = db.select("repositories", id=world.repo)
    ok(
        db.insert(
            "merge_requests",
            {
                "workspace_id": world.workspace,
                "repository_id": world.repo,
                "provider": "github",
                "provider_request_id": 909,
                "number": 9,
                "title": "Closed skill change",
                "html_url": "https://github.com/a/b/pull/9",
                "state": "closed",
                "head_sha": "2" * 40,
                "provider_created_at": "2026-12-20T00:00:00Z",
                "provider_updated_at": "2026-12-20T00:00:00Z",
            },
        )
    )
    scan(db, row, run_id=31, head="1" * 40, pr=9)
    scan(db, row, run_id=32, head="2" * 40, pr=9)

    def recorded():
        runs = db.select("scan_runs", repository_id=world.repo, pr_number=9)
        reviews = db.select("scan_reviews", repository_id=world.repo, pr_number=9)
        checks = db.select("scan_check_deliveries", order="scan_run_id", pr_number=9)
        return (
            sorted(
                (run["provider_run_id"], run["superseded_at"], run["is_current_trusted"])
                for run in runs
            ),
            sorted((item["id"], item["superseded_at"]) for item in reviews),
            # A check queued again would carry a higher generation.
            [(check["scan_run_id"], check["generation"]) for check in checks],
        )

    before = recorded()
    assert before[0][0][1] and not before[0][0][2], "the first commit starts out superseded"

    disconnect(world)
    reconnect(world, world.team.installation)

    assert db.select("merge_requests", repository_id=world.repo, state="open"), "PRs came back"
    assert recorded() == before


def psql_command() -> list[str]:
    import os

    config = Path(os.environ["VERIFY_SUPABASE_WORKDIR"]) / "supabase" / "config.toml"
    project = re.search(r'^project_id\s*=\s*"([^"]+)"', config.read_text(), re.M)[1]
    return ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres"] + [
        "-v",
        "ON_ERROR_STOP=1",
    ]


def newer_blocking_scan(world: World) -> None:
    """GitHub holds a later scan of the reviewed commit that Zentra never received."""
    full_name = f"{world.team.installation['login']}/web-app"
    number, pull = 1, world.github.pulls[full_name][1]
    repo = {"id": world.github_id}
    pull["user"] = {"id": 9000}
    pull["created_at"] = "2026-12-20T00:00:00Z"
    pull["head"] |= {"ref": "skills", "repo": repo}
    pull["base"] |= {"ref": "main", "repo": repo}
    path = ".github/workflows/skillscan.yml"
    workflow = render_workflow(scanner_sha="a" * 40, mode="pr", default_branch="main", app_id=42)
    started = "2026-12-23T00:00:00Z"
    run = {
        "id": 12,
        "run_attempt": 1,
        "status": "completed",
        "event": "pull_request",
        "path": path,
        "head_sha": pull["head"]["sha"],
        "head_branch": "skills",
        "repository": repo,
        "head_repository": repo | {"owner": {"login": world.team.installation["login"]}},
        "created_at": started,
        "run_started_at": started,
        "updated_at": "2026-12-23T00:05:00Z",
        "pull_requests": [{"number": number, "head": pull["head"], "base": pull["base"]}],
    }
    job = {"id": 120, "name": "scan", "status": "completed", "conclusion": "failure"}
    base = f"/repos/{full_name}"
    world.github.answers |= {
        base: {"id": world.github_id, "default_branch": "main"},
        f"{base}/actions/runs": {"workflow_runs": [run]},
        f"{base}/actions/runs/12/attempts/1/jobs": {
            "jobs": [job | {"run_attempt": 1, "started_at": started}]
        },
        f"{base}/contents/{path}": {
            "type": "file",
            "encoding": "base64",
            "sha": "d" * 40,
            "content": base64.b64encode(workflow.encode()).decode(),
        },
        f"{base}/issues/{number}/events": [],
        f"{base}/check-runs/120/annotations": [],
        f"{base}/commits/{pull['head']['sha']}/check-runs": {"check_runs": []},
        f"{base}/check-runs": {},
    }


def test_after_a_gap_a_newer_block_replaces_the_approval_before_anything_is_sent(
    world, monkeypatch
):
    db = world.db
    ok(db.update("scan_runs", {"started_at": "2026-12-22T00:00:00Z"}, id=world.scan["id"]))
    approval = decision(
        world, p_decision="safe", p_risk_type_keys=[], p_severity="low", p_reason="Reviewed."
    )
    # Marking something safe needs a linked GitHub account that is not the author's.
    admin = world.team.admin
    db.delete("github_user_links", user_id=admin.id)
    link = {"user_id": admin.id, "github_login": "octo", "access_token": "sealed"}
    ok(db.insert("github_user_links", link | {"github_user_id": unique_id()}))
    ok(admin.rest.rpc("save_scan_review_decision", approval))
    record = {
        "verdict": "block",
        "reasons": ["Instruction override"],
        "finding_counts": {"high": 1},
        "category_counts": {"prompt-injection": 1, "scanner": 0},
        "file_hashes": {"SKILL.md": "e" * 64},
        "policy_source": "default",
    }
    monkeypatch.setattr(scan_import, "read_record", lambda *_, **__: (record, None))
    disconnect(world)
    newer_blocking_scan(world)

    reconnect(world, world.team.installation)

    [review] = db.select("scan_reviews", id=world.review["id"])
    assert review["superseded_at"], "the approval no longer speaks for the commit"
    checks = [body for path, body in world.github.writes if path.endswith("/check-runs")]
    assert [check["conclusion"] for check in checks] == ["failure"]


def test_a_disconnect_that_deadlocks_with_a_pull_request_write_is_tried_again(world):
    """A webhook holds the pull request copy and then needs the repository; a disconnect the reverse."""
    [pull] = world.db.select("merge_requests", repository_id=world.repo)
    session = subprocess.Popen(
        psql_command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    session.stdin.write(
        "begin;\n"
        f"select 1 from public.merge_requests where id = '{pull['id']}' for update;\n"
        "select 'holding';\n"
    )
    session.stdin.flush()
    for line in session.stdout:
        if "holding" in line:
            break
    answers = []
    leave = threading.Thread(
        target=lambda: answers.append(
            world.team.admin.delete(
                f"/repository-connections/{world.team.connection['id']}", world.workspace
            )
        )
    )
    leave.start()
    # Once the disconnect waits for this session, ask for what it holds. It waited first, so the
    # database finds the cycle in its transaction and aborts that one.
    session.communicate(
        "do $$ begin for attempt in 1..500 loop\n"
        "  perform pg_stat_clear_snapshot();\n"
        "  exit when exists (select 1 from pg_stat_activity\n"
        "    where pg_backend_pid() = any (pg_blocking_pids(pid)));\n"
        "  perform pg_sleep(0.02);\n"
        "end loop; end $$;\n"
        f"select 1 from public.repositories where id = '{world.repo}' for update;\n"
        "commit;\n",
        timeout=30,
    )
    leave.join(timeout=30)

    assert session.returncode == 0, "the other side of the cycle was the one aborted"
    assert answers[0].status_code == 204, answers[0].text
    assert_detached(world, world.repo)


def test_a_decision_that_races_a_disconnect_waits_and_is_refused(world):
    """The disconnect holds the repository row; the decision must see the result, not the old row."""
    session = subprocess.Popen(
        psql_command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    session.stdin.write(
        "begin;\n"
        f"delete from public.repository_connections where id = '{world.team.connection['id']}';\n"
        "select 'holding';\n"
    )
    session.stdin.flush()
    for line in session.stdout:
        if "holding" in line:
            break
    answers = []
    save = threading.Thread(
        target=lambda: answers.append(
            world.team.admin.rest.rpc(
                "save_scan_review_decision", decision(world, p_reason="Too late")
            )
        )
    )
    save.start()
    time.sleep(1)
    waited = save.is_alive()
    session.communicate("commit;\n", timeout=30)
    save.join(timeout=30)

    assert waited, answers
    refused(answers[0])
    assert world.db.select("scan_reviews", id=world.review["id"])[0]["revision"] == 1
