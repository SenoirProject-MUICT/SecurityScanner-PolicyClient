"""What security reviews, risk types, training data, pull request actions and the scanner setup
pull request write to the workspace audit log, through the real routes. GitHub is a fake."""

# Imported fixtures are used as arguments, which reads as a redefinition.
# ruff: noqa: F811

import uuid

import httpx
import pytest

from policydesk_api.integrations.github import GitHubError, GitHubRefused, get_github_app
from policydesk_api.integrations.github_setup import UNKNOWN_RESULT
from policydesk_api.services import github_accounts, pull_requests, training_data
from policydesk_api.services.github_accounts import LinkedAccount
from tests.integration.test_audit_log import TABLE, psql, sql
from tests.integration.test_disconnected_repositories import world  # noqa: F401
from tests.integration.test_github_connect import connected, installation  # noqa: F401
from tests.integration.test_scan_reviews import queue, success  # noqa: F401
from tests.integration.test_scan_self_approval import pulls  # noqa: F401
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401
from tests.integration.test_scanner_setup import (  # noqa: F401
    CHOICES,
    host,
    paths,
    setup_workspace,
)
from tests.integration.test_training_capture import capture  # noqa: F401
from tests.support.audit_capture import added, brief, mark, one, refused, refusing

# --- Security reviews ----------------------------------------------------------------------


def review_at(workspace: str, review: dict) -> str:
    return f"/workspaces/{workspace}/scan-reviews/{review['id']}"


def decision(review: dict, **values) -> dict:
    return {
        "decision": "risky",
        "risk_type_keys": ["prompt-injection"],
        "severity": "high",
        "reason": "TYPED-REASON-never-logged",
        "revision": review["revision"],
        "scan_run_id": review["scan_run_id"],
        **values,
    }


@pytest.fixture
def one_review(queue):
    owner, reviewer, admin, outsider, workspace, scan = queue
    since = mark(workspace)
    scan(1)
    (review,) = success(owner.get(f"/workspaces/{workspace}/scan-reviews"))
    assignee, other = (owner, admin) if review["assignee_id"] == owner.id else (admin, owner)
    # A scan arriving, and the review it assigns by itself, are nobody's action.
    assert added(workspace, since) == []
    return workspace, review, assignee, other, scan


def test_taking_and_reassigning_name_both_people_and_a_repeat_writes_nothing(one_review):
    workspace, review, assignee, other, _ = one_review
    names = {assignee.id: assignee.name, other.id: other.name}
    since = mark(workspace)

    success(other.post(f"{review_at(workspace, review)}/take"))
    entry = one(added(workspace, since), "review.taken")
    assert entry["details"] == {
        "before": {"assignee": names[assignee.id]},
        "after": {"assignee": other.name},
    }
    assert (entry["category"], entry["target_type"], entry["target_id"], entry["target_label"]) == (
        "reviews",
        "scan_review",
        review["id"],
        "repo #1",
    )
    assert entry["actor_id"] == other.id

    since = mark(workspace)
    success(other.post(f"{review_at(workspace, review)}/take"))
    assert added(workspace, since) == []

    success(other.put(f"{review_at(workspace, review)}/assignee", json={"user_id": assignee.id}))
    entry = one(added(workspace, since), "review.reassigned")
    assert entry["details"] == {
        "before": {"assignee": other.name},
        "after": {"assignee": assignee.name},
    }


def test_a_review_does_not_change_hands_without_its_entry(one_review, db):
    workspace, review, assignee, other, _ = one_review
    with refusing(workspace, "review.taken"):
        refused(lambda: other.post(f"{review_at(workspace, review)}/take"))
    assert db.select("scan_reviews", id=review["id"])[0]["assignee_id"] == assignee.id


def test_a_decision_and_its_edit_record_the_choices_and_never_the_reason(one_review):
    workspace, review, assignee, _, _ = one_review
    path = f"{review_at(workspace, review)}/decision"
    since = mark(workspace)

    saved = success(assignee.put(path, json=decision(review)))
    entry = one(added(workspace, since), "review.decided")
    assert entry["details"] == {
        "decision": "risky",
        "severity": "high",
        "risk_keys": ["prompt-injection"],
        "risk_keys_total": 1,
        "self_approval": False,
    }
    assert (entry["actor_id"], entry["target_id"]) == (assignee.id, review["id"])

    since = mark(workspace)
    success(assignee.put(path, json=decision(saved)))
    assert added(workspace, since) == []

    saved = success(assignee.put(path, json=decision(saved, reason="ANOTHER-TYPED-REASON")))
    entry = one(added(workspace, since), "review.decision_edited")
    assert entry["details"] == {
        "before": {},
        "after": {},
        "decision": "risky",
        "self_approval": False,
        "reason_changed": True,
    }

    since = mark(workspace)
    success(
        assignee.put(path, json=decision(saved, decision="safe", risk_type_keys=[], severity="low"))
    )
    entry = one(added(workspace, since), "review.decision_edited")
    assert entry["details"] == {
        "before": {
            "decision": "risky",
            "severity": "high",
            "risk_keys": ["prompt-injection"],
            "risk_keys_total": 1,
        },
        "after": {"decision": "safe", "severity": "low", "risk_keys": [], "risk_keys_total": 0},
        "self_approval": False,
    }
    everything = sql(
        f"select coalesce(string_agg(entry::text, ' '), '') from {TABLE} entry "
        f"where workspace_id = '{workspace}';"
    )
    assert "TYPED-REASON" not in everything


def test_marking_ones_own_pull_request_safe_says_so(pulls):
    owner, admin, workspace, link, opened, review, decide, allow = pulls
    link(admin, 501)
    opened(501)
    item = review()
    success(allow(owner))
    since = mark(workspace)

    success(decide(admin, item))

    rows = [row for row in added(workspace, since) if row["category"] == "reviews"]
    assert one(rows, "review.decided")["details"]["self_approval"] is True


def test_a_decision_is_not_saved_without_its_entry(one_review, db):
    workspace, review, assignee, _, _ = one_review
    with refusing(workspace, "review.decided"):
        refused(
            lambda: assignee.put(f"{review_at(workspace, review)}/decision", json=decision(review))
        )
    assert db.select("scan_reviews", id=review["id"])[0]["decision"] is None


def test_risk_types_record_additions_and_removals_only(queue, db, person):
    owner, _, _, _, workspace, _ = queue
    base = f"/workspaces/{workspace}/scan-risk-types"
    fresh = person("Fresh")
    # The catalogue every new workspace starts with is nobody's addition.
    seeded = fresh.new_workspace("Seeded")
    assert added_reviews(seeded, 0) == []
    since = mark(workspace)
    body = {"key": "data-leak", "name": "Data leak", "definition": "DEFINITION-never-logged"}

    success(owner.post(base, json=body))
    entry = one(added(workspace, since), "risk_type.added")
    assert (entry["target_type"], entry["target_id"], entry["target_label"], entry["details"]) == (
        "risk_type",
        "data-leak",
        "Data leak",
        {"key": "data-leak"},
    )
    assert entry["actor_id"] == owner.id

    since = mark(workspace)
    success(owner.delete(f"{base}/data-leak"))
    one(added(workspace, since), "risk_type.removed")
    since = mark(workspace)
    success(owner.delete(f"{base}/data-leak"))
    assert added(workspace, since) == []


def added_reviews(workspace: str, since: int) -> list[dict]:
    return [row for row in added(workspace, since) if row["category"] == "reviews"]


def test_a_risk_type_is_not_added_without_its_entry(queue, db):
    owner, _, _, _, workspace, _ = queue
    body = {"key": "data-leak", "name": "Data leak", "definition": "d"}
    with refusing(workspace, "risk_type.added"):
        refused(lambda: owner.post(f"/workspaces/{workspace}/scan-risk-types", json=body))
    assert db.select("scan_risk_types", order="key", workspace_id=workspace, key="data-leak") == []


def test_opening_a_pull_request_reconciles_without_blaming_the_reader(world):
    """GET /review-requests/{id} starts a reconciliation that can create and reassign reviews."""
    workspace = world.workspace
    sql(f"delete from public.scan_reviews where workspace_id = '{workspace}';")
    [request] = world.db.select("merge_requests", repository_id=world.repo, number=1)
    since = mark(workspace)

    response = world.team.member.get(f"/review-requests/{request['id']}", workspace)

    assert response.status_code == 200, response.text
    assert [row for row in added(workspace, since) if row["actor_id"] == world.team.member.id] == []


# --- Training data -------------------------------------------------------------------------


def finished(capture, db):
    """One finished review and its training sample."""
    run = capture["scan"](1, pr=1)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    return capture["sample_of"](review["id"])


def test_a_download_records_the_format_the_count_and_the_filters(capture, db):
    finished(capture, db)
    owner, workspace = capture["owner"], capture["workspace"]
    since = mark(workspace)

    response = owner.get(
        f"/workspaces/{workspace}/training-data/download",
        params={
            "format": "full",
            "decision": "risky",
            "from_date": "2020-01-01",
            "to_date": "2030-12-31",
        },
    )
    assert response.status_code == 200, response.text

    entry = one(added(workspace, since), "training.downloaded")
    assert entry["details"] == {
        "format": "full",
        "count": 1,
        "filters": {"decision": "risky", "from_date": "2020-01-01", "to_date": "2030-12-31"},
    }
    assert (entry["category"], entry["target_type"], entry["target_id"], entry["target_label"]) == (
        "training",
        "workspace",
        workspace,
        "Team",
    )
    assert entry["actor_id"] == owner.id


def test_nothing_is_downloaded_without_its_entry(capture, db):
    finished(capture, db)
    owner, workspace = capture["owner"], capture["workspace"]
    with refusing(workspace, "training.downloaded"):
        refused(
            lambda: owner.get(
                f"/workspaces/{workspace}/training-data/download", params={"format": "full"}
            )
        )
    assert db.select("training_downloads", order="id", workspace_id=workspace) == []


def test_the_download_entry_is_committed_before_any_data_is_read(capture, db, monkeypatch):
    finished(capture, db)
    owner, workspace = capture["owner"], capture["workspace"]
    since = mark(workspace)
    read, seen = training_data._chunks, []

    def chunks(*args):
        # Another connection sees only what is committed.
        seen.append([row["action"] for row in added(workspace, since)])
        yield from read(*args)

    monkeypatch.setattr(training_data, "_chunks", chunks)
    response = owner.get(
        f"/workspaces/{workspace}/training-data/download", params={"format": "full"}
    )

    assert response.status_code == 200, response.text
    assert seen == [["training.downloaded"]]


def test_a_download_that_fails_while_reading_keeps_its_entry(capture, db, monkeypatch):
    finished(capture, db)
    owner, workspace = capture["owner"], capture["workspace"]
    since = mark(workspace)

    def broken(*args):
        yield "{"
        raise RuntimeError("the read broke")

    monkeypatch.setattr(training_data, "_chunks", broken)
    response = owner.get(
        f"/workspaces/{workspace}/training-data/download", params={"format": "full"}
    )
    assert response.status_code >= 500, response.text

    one(added(workspace, since), "training.downloaded")
    [download] = db.select("training_downloads", order="id", workspace_id=workspace)
    assert download["status"] == "failed"


def test_excluding_including_and_retention_record_changes_only(capture, db):
    sample = finished(capture, db)
    owner, workspace = capture["owner"], capture["workspace"]
    exclusion = f"/workspaces/{workspace}/training-samples/{sample['id']}/exclusion"
    settings = f"/workspaces/{workspace}/training-settings"
    since = mark(workspace)

    success(owner.put(exclusion, json={"excluded": False}))
    success(owner.put(settings, json={"retention_days": None}))
    assert added(workspace, since) == []

    success(owner.put(exclusion, json={"excluded": True}))
    success(owner.put(exclusion, json={"excluded": True}))
    success(owner.put(exclusion, json={"excluded": False}))
    rows = added(workspace, since)
    assert brief(rows) == [
        ("training.sample_excluded", "", {}),
        ("training.sample_included", "", {}),
    ]
    assert {(row["target_type"], row["target_id"]) for row in rows} == {
        ("training_sample", sample["id"])
    }

    since = mark(workspace)
    success(owner.put(settings, json={"retention_days": 90}))
    success(owner.put(settings, json={"retention_days": 90}))
    success(owner.put(settings, json={"retention_days": None}))
    rows = added(workspace, since)
    assert brief(rows) == [
        ("training.retention_changed", "Team", {"before": {"days": None}, "after": {"days": 90}}),
        ("training.retention_changed", "Team", {"before": {"days": 90}, "after": {"days": None}}),
    ]


def test_training_settings_do_not_change_without_their_entries(capture, db):
    sample = finished(capture, db)
    owner, workspace = capture["owner"], capture["workspace"]
    with refusing(workspace, "training.sample_excluded"):
        refused(
            lambda: owner.put(
                f"/workspaces/{workspace}/training-samples/{sample['id']}/exclusion",
                json={"excluded": True},
            )
        )
    with refusing(workspace, "training.retention_changed"):
        refused(
            lambda: owner.put(
                f"/workspaces/{workspace}/training-settings", json={"retention_days": 30}
            )
        )
    assert db.select("training_samples", id=sample["id"])[0]["excluded"] is False
    assert db.select("training_settings", order="workspace_id", workspace_id=workspace) == []


# --- Merge, close and reopen ---------------------------------------------------------------


@pytest.fixture
def pull(connected, github, db, monkeypatch):
    """An imported pull request and a person who has authorized GitHub."""
    [connection] = connected.admin.connections(connected.workspace)
    repo = next(item for item in connection["repositories"] if item["name"] == "web-app")
    [row] = db.select("merge_requests", repository_id=repo["id"], number=1)
    full_name = f"{connected.installation['login']}/web-app"
    monkeypatch.setattr(
        github_accounts, "linked_account", lambda _: LinkedAccount("ada", "user-token")
    )
    # What GitHub shows afterwards is read through GraphQL, which is not what is under test here.
    monkeypatch.setattr(pull_requests, "get_status", lambda *_: {})
    github.answers[f"/repos/{full_name}/pulls/1/merge"] = {}

    def act(action: str):
        body = {"method": "squash", "head_sha": row["head_sha"]} if action == "merge" else None
        if action != "merge":
            github.answers[f"/repos/{full_name}/pulls/1"] = github.pulls[full_name][1]
        return connected.admin.post(
            f"/review-requests/{row['id']}/{action}", connected.workspace, json=body
        )

    return connected, row, full_name, act


def outcomes(rows: list[dict]) -> list[tuple]:
    return [(row["action"], row["outcome"]) for row in rows]


@pytest.mark.parametrize(
    ("action", "name", "extra"),
    [
        ("merge", "pull_request.merged", {"method": "squash"}),
        ("close", "pull_request.closed", {}),
        ("reopen", "pull_request.reopened", {}),
    ],
)
def test_a_pull_request_action_is_started_then_succeeds(pull, github, action, name, extra):
    connected, row, full_name, act = pull
    if action == "reopen":
        github.pulls[full_name][1]["state"] = "closed"
    since = mark(connected.workspace)

    response = act(action)

    assert response.status_code == 200, response.text
    rows = added(connected.workspace, since)
    assert outcomes(rows) == [(name, "started"), (name, "succeeded")]
    assert rows[0]["operation_id"] == rows[1]["operation_id"] is not None
    for entry in rows:
        assert entry["details"] == {"repository": full_name, "number": 1, **extra}
        assert (entry["target_type"], entry["target_id"], entry["target_label"]) == (
            "pull_request",
            row["id"],
            "web-app #1",
        )
        assert entry["actor_id"] == connected.admin.id


def test_each_refused_attempt_is_its_own_operation(pull, github):
    connected, _, full_name, act = pull
    del github.answers[f"/repos/{full_name}/pulls/1/merge"]  # GitHub answers 404: a refusal
    since = mark(connected.workspace)

    assert not act("merge").is_success
    assert not act("merge").is_success

    rows = added(connected.workspace, since)
    assert (
        outcomes(rows)
        == [("pull_request.merged", "started"), ("pull_request.merged", "failed")] * 2
    )
    assert len({row["operation_id"] for row in rows}) == 2


@pytest.mark.parametrize("lost", ["timeout", "server_error"])
def test_a_merge_with_no_clear_answer_stays_started(pull, github, lost):
    """GitHub may have merged: "failed" would stay in the log for ever."""
    connected, _, _, act = pull

    def handle(request: httpx.Request) -> httpx.Response:
        if request.method == "PUT":
            if lost == "timeout":
                raise httpx.ReadTimeout("no answer", request=request)
            return httpx.Response(502)
        return github._handle(request)

    get_github_app().http = httpx.Client(transport=httpx.MockTransport(handle))
    since = mark(connected.workspace)

    response = act("merge")

    assert response.status_code == 502 and "unknown" in response.json()["detail"], response.text
    assert outcomes(added(connected.workspace, since)) == [("pull_request.merged", "started")]


@pytest.mark.parametrize(("action", "state"), [("close", "closed"), ("reopen", "open")])
def test_a_pull_request_already_in_that_state_writes_nothing(pull, github, action, state):
    connected, _, full_name, act = pull
    github.pulls[full_name][1]["state"] = state
    github.writes.clear()
    since = mark(connected.workspace)

    response = act(action)

    assert response.status_code == 200, response.text
    assert added(connected.workspace, since) == []
    assert github.writes == []


def test_github_is_not_called_when_started_cannot_be_written(pull, github):
    connected, _, _, act = pull
    github.writes.clear()

    with refusing(connected.workspace, "pull_request.merged"):
        refused(lambda: act("merge"))

    assert github.writes == []


def test_a_lost_outcome_does_not_report_a_done_action_as_failed(pull, github):
    connected, _, full_name, act = pull
    since = mark(connected.workspace)
    name = f"audit_refuse_{uuid.uuid4().hex[:10]}"
    sql(f"""
        create function public.{name}() returns trigger language plpgsql as $$
        begin raise exception 'audit insert refused'; end; $$;
        create trigger {name} before insert on {TABLE} for each row
          when (new.workspace_id = '{connected.workspace}' and new.outcome <> 'started')
          execute function public.{name}();
    """)
    try:
        response = act("merge")
    finally:
        sql(f"drop trigger {name} on {TABLE}; drop function public.{name}();")

    assert response.status_code == 200, response.text
    assert [path for path, _ in github.writes] == [f"/repos/{full_name}/pulls/1/merge"]
    assert outcomes(added(connected.workspace, since)) == [("pull_request.merged", "started")]


def test_an_action_refused_before_github_writes_nothing(pull, monkeypatch):
    connected, _, _, act = pull
    monkeypatch.setattr(github_accounts, "linked_account", lambda _: None)
    since = mark(connected.workspace)

    assert act("merge").status_code == 403
    assert added(connected.workspace, since) == []


# --- The scanner setup pull request ----------------------------------------------------------


def open_setup(owner, workspace: str, repo: str):
    return owner.post(paths(repo)[3], workspace, json=CHOICES)


def test_opening_the_setup_pr_is_started_then_succeeds_with_its_number(setup_workspace, host):
    owner, _, _, _, workspace, repo = setup_workspace
    since = mark(workspace)

    response = open_setup(owner, workspace, repo)
    assert response.is_success, response.text

    rows = added(workspace, since)
    assert outcomes(rows) == [
        ("scanner.setup_pr_opened", "started"),
        ("scanner.setup_pr_opened", "succeeded"),
    ]
    assert rows[0]["operation_id"] == rows[1]["operation_id"]
    assert rows[0]["details"] == {"version": CHOICES["version"], "mode": "pr"}
    assert rows[1]["details"] == {"version": CHOICES["version"], "mode": "pr", "pr_number": 7}
    for entry in rows:
        assert (
            entry["category"],
            entry["target_type"],
            entry["target_id"],
            entry["target_label"],
        ) == (
            "scanner",
            "repository",
            repo,
            "scanner-test/repo",
        )
        assert entry["actor_id"] == owner.id

    # The one already open is returned: GitHub is not changed, so there is nothing to record.
    since = mark(workspace)
    assert open_setup(owner, workspace, repo).is_success
    assert added(workspace, since) == []


def test_a_setup_pr_github_refuses_is_recorded_as_failed(setup_workspace, host):
    owner, _, _, _, workspace, repo = setup_workspace
    host.refuse_commit = GitHubRefused(403, "no")
    since = mark(workspace)

    assert open_setup(owner, workspace, repo).status_code == 409

    assert outcomes(added(workspace, since)) == [
        ("scanner.setup_pr_opened", "started"),
        ("scanner.setup_pr_opened", "failed"),
    ]


@pytest.mark.parametrize("answer", ["none", "unreadable"])
def test_a_setup_pr_with_no_clear_answer_stays_started(setup_workspace, host, monkeypatch, answer):
    owner, _, _, _, workspace, repo = setup_workspace

    def open_pull(*_):
        if answer == "none":
            raise GitHubError(UNKNOWN_RESULT)
        return {}  # success, but no pull request in the reply

    monkeypatch.setattr(host, "open_pull", open_pull)
    since = mark(workspace)

    assert not open_setup(owner, workspace, repo).is_success

    assert outcomes(added(workspace, since)) == [("scanner.setup_pr_opened", "started")]


def test_github_is_not_touched_when_the_setup_entry_cannot_be_written(setup_workspace, host, db):
    owner, _, _, _, workspace, repo = setup_workspace
    with refusing(workspace, "scanner.setup_pr_opened"):
        refused(lambda: open_setup(owner, workspace, repo))
    assert (host.created, host.commits, host.pulls) == ([], [], {})
    assert db.select("scanner_setup_requests", repository_id=repo, order="created_at") == []


def test_no_capture_function_can_be_called_by_an_api_role():
    result = psql(
        "select coalesce(string_agg(p.proname, ','), '') from pg_proc p "
        "where p.pronamespace = 'public'::regnamespace and p.proname ~ '^audit_' "
        "and (has_function_privilege('anon', p.oid, 'execute') "
        "or has_function_privilege('authenticated', p.oid, 'execute') "
        "or has_function_privilege('service_role', p.oid, 'execute'));"
    )
    assert result.stdout.strip() == "", result.stdout + result.stderr
