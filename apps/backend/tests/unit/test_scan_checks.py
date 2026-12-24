"""The Zentra App's own check for every trusted scan of an open pull request."""

import httpx
import pytest

from policydesk_api.integrations.github import GitHubNotFound
from policydesk_api.integrations.github_reviews import GitHubReviews
from policydesk_api.services import scan_checks
from tests.unit.test_scan_review_delivery import (  # noqa: F401
    HEAD,
    gone_while_reading,
    newer_run,
    stamp,
    world,
)


class Queue:
    """The check queue and its database functions, in memory."""

    def __init__(self, scan: dict) -> None:
        self.scan = scan
        self.generation = 1
        self.state, self.reason = "pending", None
        self.claimed = None
        self.decision = None
        self.trusted_elsewhere = False
        self.resent_review = 0

    def claim(self, _admin, _scan_id, claim):
        if self.claimed or self.state == "sent":
            return None
        self.claimed = claim
        return {**self.scan, "generation": self.generation}

    def finish(self, _admin, row, claim, state, reason, resend_review):
        assert claim == self.claimed
        self.claimed = None
        self.state, self.reason = state, reason
        self.resent_review += resend_review
        return row["generation"] == self.generation


@pytest.fixture
def checks(world, monkeypatch):  # noqa: F811
    github, store = world
    store.scan.update(
        id="scan",
        repository_id="repo",
        workspace_id="workspace",
        pr_number=7,
        verdict="allow",
        advisory_reason=None,
    )
    queue = Queue(store.scan)
    repository = scan_checks.repository
    monkeypatch.setattr(scan_checks, "get_github_app", scan_checks.delivery.get_github_app)
    monkeypatch.setattr(scan_checks, "get_admin_client", lambda: None)
    monkeypatch.setattr(repository, "claim_check", queue.claim)
    monkeypatch.setattr(repository, "finish_check", queue.finish)
    monkeypatch.setattr(repository, "check_decision", lambda *_: queue.decision)
    monkeypatch.setattr(repository, "has_trusted_scan", lambda *_: queue.trusted_elsewhere)

    def send(**scan):
        queue.scan.update(scan)
        queue.state = "pending"
        scan_checks.deliver("scan")
        return queue.state

    return github, queue, send


def only(github):
    (check,) = github.checks
    return check["status"], check.get("conclusion"), check["output"]["summary"]


@pytest.mark.parametrize(
    ("verdict", "status", "conclusion"),
    [
        ("allow", "completed", "success"),
        ("nothing_to_scan", "completed", "success"),
        ("block", "completed", "failure"),
        ("error", "completed", "failure"),
        ("review", "queued", None),
    ],
)
def test_every_trusted_verdict_has_its_check_and_none_is_neutral(
    checks, verdict, status, conclusion
):
    github, _, send = checks
    assert send(verdict=verdict) == "sent"
    assert only(github)[:2] == (status, conclusion)
    (check,) = github.checks
    assert (check["name"], check["head_sha"]) == ("Zentra security review", HEAD)
    assert check["external_id"] == "zentra:pr:7:scan:99.1"
    assert github.reruns == [] and github.denied == []


def test_sending_again_writes_nothing(checks):
    github, _, send = checks
    send()
    github.writes.clear()
    assert send() == "sent"
    assert github.writes == []


@pytest.mark.parametrize(
    ("reason", "says"),
    [
        ("fork", "fork"),
        ("workflow_changed", "workflow"),
        ("workflow_only_on_branch", "default branch"),
        ("workflow_unverified_dependencies", "workflow"),
        ("trust_off", "trust"),
    ],
)
def test_an_untrusted_scan_never_passes_and_says_what_to_do(checks, reason, says):
    github, _, send = checks
    send(authority="advisory", advisory_reason=reason, is_current_trusted=False, verdict="allow")
    status, conclusion, summary = only(github)
    assert (status, conclusion) == ("completed", "failure")
    assert says in summary.lower()


def test_an_untrusted_scan_does_not_replace_a_trusted_one(checks):
    github, queue, send = checks
    queue.trusted_elsewhere = True
    assert send(authority="advisory", advisory_reason="workflow_changed", is_current_trusted=False)
    assert github.writes == []


def test_a_replaced_scan_and_an_old_one_job_workflow_get_no_check(checks):
    github, _, send = checks
    send(is_current_trusted=False)
    github.workflow = "name: skillscan\non: pull_request\njobs:\n  skillscan:\n    steps: []\n"
    send(is_current_trusted=True)
    assert github.writes == []


def named(github):
    return {check["name"]: check.get("conclusion") for check in github.checks}


PLAIN = "Zentra security review"


def scanned_against(github, branch):
    github.pull.update(base={"ref": branch})
    github.notices[0] = {"title": "zentra-base-ref", "message": branch}


def test_a_pass_against_another_branch_has_its_own_name(checks):
    github, _, send = checks
    scanned_against(github, "release")
    send()
    assert named(github) == {f"{PLAIN} (release)": "success"}


def test_a_retarget_takes_the_earlier_pass_back_and_judges_the_new_name(checks):
    github, _, send = checks
    send()
    github.pull.update(base={"ref": "release"})  # the scan compared against main
    assert send() == "sent"
    assert named(github) == {PLAIN: "failure", f"{PLAIN} (release)": "failure"}


def test_a_rewritten_target_takes_the_pass_back(checks):
    github, _, send = checks
    send()
    github.tip, github.compare = "f" * 40, httpx.Response(404)
    assert send() == "sent"
    status, conclusion, summary = only(github)
    assert (status, conclusion) == ("completed", "failure")
    assert "Push a commit" in summary


def test_two_open_pull_requests_on_one_commit_are_told_on_a_failing_check(checks):
    github, _, send = checks
    github.pulls_at_head = [
        {"number": n, "state": "open", "head": {"sha": HEAD}, "base": {"ref": ref}}
        for n, ref in ((7, "main"), (8, "release"))
    ]
    assert send(pr_number=None) == "sent"
    assert named(github) == {PLAIN: "failure", f"{PLAIN} (release)": "failure"}
    assert all("share this commit" in c["output"]["summary"] for c in github.checks)
    github.writes.clear()
    send(pr_number=None)
    assert github.writes == []


def test_a_run_whose_target_changed_after_it_started_says_so(checks):
    github, _, send = checks
    send(authority="advisory", advisory_reason="base_changed", is_current_trusted=False)
    status, conclusion, summary = only(github)
    assert (status, conclusion) == ("completed", "failure")
    assert "target branch changed" in summary.lower()


def test_a_run_from_before_the_pull_request_was_opened_says_that(checks):
    github, _, send = checks
    github.pull["created_at"] = "2026-12-23T02:30:00Z"
    # A re-run started after the opening: the run itself is what counts.
    github.run_created_at = "2026-12-23T02:00:00Z"
    send(
        authority="advisory",
        advisory_reason="base_changed",
        is_current_trusted=False,
        started_at="2026-12-23T03:00:00+00:00",
    )
    status, conclusion, summary = only(github)
    assert (status, conclusion) == ("completed", "failure")
    assert summary.endswith(
        "This scan started before the pull request was opened. Push a new commit to scan again."
    )


def test_a_run_deleted_on_github_still_gets_its_explanation(checks, monkeypatch):
    github, queue, send = checks

    def gone(*_args):
        raise GitHubNotFound("gone")

    monkeypatch.setattr(GitHubReviews, "run", gone)

    state = send(authority="advisory", advisory_reason="base_changed", is_current_trusted=False)

    assert state == "sent"
    assert only(github) == ("completed", "failure", scan_checks.UNTRUSTED["base_changed"])


def test_github_not_answering_passes_nothing_and_is_retried(checks):
    github, queue, send = checks
    github.tip, github.compare = "f" * 40, httpx.Response(503)
    assert send() == "failed"
    assert github.writes == []
    github.compare = httpx.Response(200, json={"status": "ahead"})
    scan_checks.deliver("scan")
    assert (queue.state, only(github)[1]) == ("sent", "success")


@pytest.mark.parametrize("change", [{"state": "closed"}, {"head": {"sha": "d" * 40}}])
def test_only_the_open_pull_request_at_the_scanned_commit_gets_a_check(checks, change):
    github, _, send = checks
    github.pull.update(change)
    assert send() == "sent"
    assert github.writes == []


def test_a_decided_review_is_left_to_the_decision_sender(checks):
    github, queue, send = checks
    queue.decision = "safe"
    assert send(verdict="review") == "sent"
    assert github.writes == [] and queue.resent_review == 1


@pytest.mark.parametrize(
    ("changes", "judged"), [({"base": {"ref": {"from": "main"}}}, 1), ({"title": {}}, 0)]
)
def test_a_retargeted_pull_request_has_its_checks_judged_again(monkeypatch, changes, judged):
    from unittest.mock import Mock

    from policydesk_api.services import github_webhooks

    retargeted = Mock()
    monkeypatch.setattr(github_webhooks.scan_checks, "retargeted", retargeted)
    connection = {"id": "c", "status": "active"}
    row = {"id": "repo", "connection_id": "c", "is_linked": True}
    monkeypatch.setattr(github_webhooks, "_connection_for", lambda *_: connection)
    monkeypatch.setattr(github_webhooks.repository, "get_repository_by_provider_id", lambda *_: row)
    monkeypatch.setattr(github_webhooks.scanner_setup, "is_open_setup_pull", lambda *_: False)
    monkeypatch.setattr(github_webhooks.repository_sync, "refresh_pull_request", Mock())
    payload = {"action": "edited", "number": 7, "pull_request": {"number": 7}, "changes": changes}
    github_webhooks._handle_pull_request(None, payload)
    assert retargeted.call_count == judged


def test_a_decision_made_while_the_waiting_check_was_created_is_published_again(checks):
    github, queue, send = checks
    github.on_check_write = lambda: setattr(queue, "decision", "safe")
    assert send(verdict="review") == "sent"
    assert queue.resent_review == 1


def test_a_commit_shared_until_just_now_still_gets_its_failing_check(checks):
    github, _, send = checks
    github.pulls_at_head = [
        {"number": 7, "state": "open", "head": {"sha": HEAD}, "base": {"ref": "main"}}
    ]
    assert send(pr_number=None) == "sent"
    assert named(github) == {PLAIN: "failure"}


@pytest.mark.parametrize(("number", "expected"), [(None, "is_"), (7, "eq")])
def test_the_trusted_scan_lookup_handles_a_shared_commit(number, expected):
    from unittest.mock import MagicMock

    from policydesk_api.repositories import scan_reviews

    client = MagicMock()
    query = client.table.return_value.select.return_value
    for method in ("eq", "is_", "limit"):
        getattr(query, method).return_value = query
    query.execute.return_value.data = []
    scan = {"repository_id": "repo", "pr_number": number, "head_sha": HEAD}
    assert scan_reviews.has_trusted_scan(client, scan) is False
    used = [c for c in query.method_calls if c[1] and c[1][0] == "pr_number"]
    assert [name for name, *_ in used] == [expected]


@pytest.mark.parametrize("verdict", ["allow", "nothing_to_scan"])
def test_a_pass_is_not_published_past_a_newer_scan_zentra_has_not_read(checks, verdict):
    github, queue, send = checks
    newer_run(github)

    assert send(verdict=verdict, started_at=stamp(99, 1)) == "failed"
    assert github.writes == []
    assert "newer scan" in queue.reason


def test_a_published_pass_is_taken_back_when_a_newer_scan_appears(checks):
    github, _, send = checks
    assert send() == "sent"
    newer_run(github)

    assert send() == "failed"
    assert only(github)[:2] == ("completed", "failure")


def test_a_block_is_published_whatever_scans_came_later(checks):
    github, _, send = checks
    newer_run(github)

    assert send(verdict="block") == "sent"
    assert only(github)[:2] == ("completed", "failure")


@pytest.mark.parametrize("shared", [False, True])
def test_a_disconnect_while_checking_writes_nothing_to_github(checks, monkeypatch, shared):
    github, queue, send = checks
    github.pulls_at_head = [github.pull]
    gone_while_reading(monkeypatch)

    assert send(pr_number=None if shared else 7) == "failed"
    assert github.writes == []
    assert queue.reason == "Reconnect GitHub for this repository."


@pytest.mark.parametrize("authority", ["trusted", "advisory"])
def test_a_scan_replaced_while_checking_publishes_nothing(checks, monkeypatch, authority):
    """A newer scan imported during the GitHub reads has its own check: this one must not cover it."""
    github, queue, send = checks
    repository = scan_checks.repository
    trusted_elsewhere = iter([False])
    monkeypatch.setattr(repository, "has_trusted_scan", lambda *_: next(trusted_elsewhere, True))
    monkeypatch.setattr(
        repository, "get_delivery_scan", lambda *_: queue.scan | {"is_current_trusted": False}
    )

    assert send(authority=authority, advisory_reason="fork") == "sent"
    assert github.writes == []
