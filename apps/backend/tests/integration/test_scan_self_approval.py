"""Who may mark a pull request safe, and the queue behind the App's own check."""

from uuid import uuid4

import pytest

from tests.integration.test_scan_reviews import queue, success  # noqa: F401
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401

OPENED = "You opened this pull request, so another reviewer has to mark it safe."
LINK = "Link your GitHub account before marking this safe."


@pytest.fixture
def pulls(db, queue):  # noqa: F811
    """The review queue, plus who opened a pull request and whose GitHub account is whose."""
    owner, _, admin, _, workspace, scan = queue
    repo = db.select("repositories", workspace_id=workspace)[0]["id"]
    # These tests say for themselves who has linked an account.
    for person in (owner, admin):
        db.delete("github_user_links", user_id=person.id)

    def link(person, github_id):
        row = {
            "user_id": person.id,
            "github_user_id": github_id,
            "github_login": "octo",
            "access_token": "sealed",
        }
        assert db.insert("github_user_links", row).is_success

    def opened(github_id, pr=1):
        row = {"repository_id": repo, "pr_number": pr, "author_id": github_id}
        response = db.insert("scan_pull_authors", row)
        assert response.is_success, response.text

    def review(run_id=1, **kwargs):
        scan(run_id, **kwargs)
        rows = success(owner.get(f"/workspaces/{workspace}/scan-reviews?status=open"))
        return rows[0]

    def decide(person, item, decision="safe"):
        return person.rest.rpc(
            "save_scan_review_decision",
            {
                "p_workspace_id": workspace,
                "p_review_id": item["id"],
                "p_scan_run_id": item["scan_run_id"],
                "p_decision": decision,
                "p_risk_type_keys": [] if decision == "safe" else ["prompt-injection"],
                "p_severity": "low",
                "p_reason": "Reviewed",
                "p_revision": item["revision"],
            },
        )

    def allow(person, value=True):
        return person.rest.rpc(
            "set_scan_review_settings",
            {"p_workspace_id": workspace, "p_allow_self_approval": value},
        )

    return owner, admin, workspace, link, opened, review, decide, allow


def test_the_author_cannot_mark_their_own_pull_request_safe(pulls):
    owner, admin, _, link, opened, review, decide, _ = pulls
    link(admin, 501)
    opened(501)
    item = review()
    refused = decide(admin, item)
    assert (refused.status_code, refused.json()["message"]) == (403, OPENED)
    # Without a linked account nobody can be told apart from the author.
    refused = decide(owner, item)
    assert (refused.status_code, refused.json()["message"]) == (403, LINK)
    link(owner, 502)
    assert success(decide(owner, item))["decision"] == "safe"


def test_the_author_may_still_mark_it_risky(pulls):
    _, admin, _, link, opened, review, decide, _ = pulls
    link(admin, 501)
    opened(501)
    assert success(decide(admin, review(), "risky"))["decision"] == "risky"


def test_safe_waits_until_the_author_is_known(db, pulls):
    owner, _, workspace, link, _, review, decide, _ = pulls
    link(owner, 502)
    item = review()
    db.delete("scan_pull_authors", repository_id=item["repository_id"])
    assert decide(owner, item).status_code == 409


def test_only_the_owner_may_let_authors_approve_and_the_history_says_so(db, pulls):
    owner, admin, workspace, link, opened, review, decide, allow = pulls
    link(admin, 501)
    opened(501)
    assert allow(admin).status_code == 403
    settings = f"/workspaces/{workspace}/scan-review-settings"
    assert success(owner.get(settings)) == {"allow_self_approval": False}
    assert admin.put(settings, json={"allow_self_approval": True}).status_code == 403
    assert success(owner.put(settings, json={"allow_self_approval": True})) == {
        "allow_self_approval": True
    }
    saved = success(decide(admin, review()))
    (event,) = db.select("scan_review_events", review_id=saved["id"], kind="completed")
    assert event["details"]["self_approval"] is True


def test_the_approval_answer_says_why_and_who_can(pulls):
    owner, admin, workspace, link, opened, review, _, _ = pulls
    link(admin, 501)
    opened(501)
    path = f"/workspaces/{workspace}/scan-reviews/{review()['id']}/approval"
    assert success(admin.get(path)) == {
        "allowed": False,
        "reason": "own_pull_request",
        "eligible_reviewer_ids": [],
    }
    assert success(owner.get(path))["reason"] == "link_required"
    link(owner, 502)
    assert success(admin.get(path))["eligible_reviewer_ids"] == [owner.id]
    assert success(owner.get(path))["allowed"] is True


def test_automatic_assignment_skips_the_author(pulls):
    owner, admin, _, link, opened, review, _, _ = pulls
    link(admin, 501)
    for pr in range(1, 4):
        opened(501, pr=pr)
        assert review(pr, pr=pr)["assignee_id"] == owner.id


def test_an_own_approval_is_not_reused_once_the_setting_is_off(pulls):
    owner, admin, _, link, opened, review, decide, allow = pulls
    link(admin, 501)
    opened(501)
    success(allow(owner))
    success(decide(admin, review(1)))
    success(allow(owner, False))
    assert review(2)["decision"] is None


def test_a_completed_scan_queues_one_check_and_a_retarget_queues_it_again(db, queue):  # noqa: F811
    *_, scan = queue
    run = scan(1, verdict="allow")

    def row():
        (found,) = db.select("scan_check_deliveries", order="scan_run_id", scan_run_id=run)
        return found

    first = row()["generation"]
    assert row()["state"] == "pending"
    scan(1, verdict="allow")  # the same import again changes nothing
    assert row()["generation"] == first

    def call(name, **params):
        response = db.rpc(name, params)
        assert response.is_success, response.text
        return response.json() if response.content else None

    claim = str(uuid4())
    held = call("claim_scan_check", p_scan_run_id=run, p_claim=claim)
    assert (held["id"], held["generation"]) == (run, first)
    assert call("claim_scan_check", p_scan_run_id=run, p_claim=str(uuid4())) is None
    call("requeue_scan_checks", p_repository_id=held["repository_id"], p_pr_number=1)
    done = {
        "p_scan_run_id": run,
        "p_claim": claim,
        "p_state": "sent",
        "p_reason": None,
        "p_resend_review": False,
    }
    assert call("finish_scan_check", p_generation=first, **done) is False
    held = call("claim_scan_check", p_scan_run_id=run, p_claim=claim)  # the holder goes round
    assert call("finish_scan_check", p_generation=held["generation"], **done) is True
    assert row()["state"] == "sent"


@pytest.mark.parametrize("linked_first", [True, False])
def test_linking_another_github_account_does_not_hide_the_author(db, pulls, linked_first):
    owner, admin, _, link, opened, review, decide, _ = pulls
    if linked_first:
        link(admin, 501)
    opened(501)
    if not linked_first:
        link(admin, 501)
    item = review()
    # A later import records the author again.
    again = {"author_id": 501}
    assert db.update("scan_pull_authors", again, repository_id=item["repository_id"]).is_success
    assert db.delete("github_user_links", user_id=admin.id).is_success
    link(admin, 777)
    refused = decide(admin, item)
    assert (refused.status_code, refused.json()["message"]) == (403, OPENED)


def _call(db, name, **params):
    response = db.rpc(name, params)
    assert response.is_success, response.text
    return response.json() if response.content else None


def test_a_resend_asked_mid_send_keeps_the_sender_and_makes_it_send_again(db, pulls):
    owner, _, _, link, opened, review, decide, _ = pulls
    link(owner, 502)
    opened(501)
    item = review()
    success(decide(owner, item))
    sender, other = str(uuid4()), str(uuid4())
    held = _call(db, "claim_scan_review_delivery", p_review_id=item["id"], p_claim=sender)
    run = item["scan_run_id"]
    _call(db, "claim_scan_check", p_scan_run_id=run, p_claim=other)
    _call(
        db,
        "finish_scan_check",
        p_scan_run_id=run,
        p_claim=other,
        p_generation=1,
        p_state="sent",
        p_reason=None,
        p_resend_review=True,
    )
    # The claim is not taken from the sender: nobody writes beside it.
    assert _call(db, "claim_scan_review_delivery", p_review_id=item["id"], p_claim=other) is None
    done = {
        "p_review_id": item["id"],
        "p_claim": sender,
        "p_revision": held["revision"],
        "p_scan_run_id": run,
        "p_state": "sent",
        "p_code": None,
        "p_reason": None,
        "p_url": None,
    }
    first = held["github_generation"]
    assert _call(db, "finish_scan_review_delivery", p_generation=first, **done) is False
    held = _call(db, "claim_scan_review_delivery", p_review_id=item["id"], p_claim=sender)
    assert held["github_generation"] == first + 1
    assert _call(db, "finish_scan_review_delivery", p_generation=first + 1, **done) is True


def test_a_send_that_failed_because_github_was_away_can_be_claimed_again(db, pulls):
    owner, _, _, link, opened, review, decide, _ = pulls
    link(owner, 502)
    opened(501)
    item = review()
    success(decide(owner, item))
    claim = str(uuid4())
    held = _call(db, "claim_scan_review_delivery", p_review_id=item["id"], p_claim=claim)

    def fail(code):
        _call(
            db,
            "finish_scan_review_delivery",
            p_review_id=item["id"],
            p_claim=claim,
            p_revision=held["revision"],
            p_scan_run_id=held["scan_run_id"],
            p_generation=held["github_generation"],
            p_state="failed",
            p_code=code,
            p_reason="x",
            p_url=None,
        )
        return _call(db, "claim_scan_review_delivery", p_review_id=item["id"], p_claim=claim)

    assert (fail("github_unavailable") or {}).get("id") == item["id"]
    assert not (fail("permission_missing") or {}).get("id")


def test_a_shared_commit_and_a_changed_target_queue_checks(db, queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    shared = scan(3, pr=None, verdict="allow", head="d" * 40)
    repo = db.select("repositories", workspace_id=workspace)[0]["id"]

    def row(run):
        return db.select("scan_check_deliveries", order="scan_run_id", scan_run_id=run)

    assert row(shared) == []
    _call(
        db,
        "queue_shared_scan_check",
        p_repository_id=repo,
        p_provider_run_id=3,
        p_run_attempt=1,
    )
    assert [(item["pr_number"], item["state"]) for item in row(shared)] == [(None, "pending")]

    scan(4, pr=4, verdict="allow", advisory=True, advisory_reason="base_changed")
    run = scan(5, pr=5, verdict="allow")
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    now = "2026-12-23T00:00:00Z"
    pull = {
        "workspace_id": workspace,
        "repository_id": repo,
        "provider": "github",
        "provider_request_id": 5,
        "number": 5,
        "title": "t",
        "target_branch": "release",
        "html_url": "https://github.com/o/r/pull/5",
        "state": "open",
        "provider_created_at": now,
        "provider_updated_at": now,
    }
    assert connection and db.insert("merge_requests", pull).is_success
    before = row(run)[0]["generation"]
    # Any path that learns of the new target (webhook, sync, reconciliation) judges it again.
    assert db.update("merge_requests", {"target_branch": "main"}, repository_id=repo).is_success
    assert row(run)[0]["generation"] == before + 1
