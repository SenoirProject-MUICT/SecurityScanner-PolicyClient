"""The delivery state of a decision: queued by the database, sent by one holder at a time."""

from uuid import uuid4

import pytest

from tests.integration.test_scan_reviews import queue, success  # noqa: F401
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401


def test_a_decision_is_queued_claimed_once_and_re_queued_when_it_changes(db, queue):  # noqa: F811
    owner, reviewer, admin, outsider, workspace, scan = queue
    scan(1)
    (item,) = success(owner.get(f"/workspaces/{workspace}/scan-reviews"))
    assert item["github_state"] is None
    review = f"/workspaces/{workspace}/scan-reviews/{item['id']}"
    retry = {"p_workspace_id": workspace, "p_review_id": item["id"]}
    # Nothing to send before a decision.
    assert owner.rest.rpc("request_scan_review_delivery", retry).status_code == 409

    first, second = str(uuid4()), str(uuid4())
    decision = {
        "p_workspace_id": workspace,
        "p_review_id": item["id"],
        "p_scan_run_id": item["scan_run_id"],
        "p_decision": "safe",
        "p_risk_type_keys": [],
        "p_severity": "low",
        "p_reason": "Reviewed",
        "p_revision": 0,
    }
    saved = success(owner.rest.rpc("save_scan_review_decision", decision))
    assert saved["github_state"] == "pending"

    def claim(token):
        response = db.rpc(
            "claim_scan_review_delivery", {"p_review_id": item["id"], "p_claim": token}
        )
        assert response.is_success, response.text
        return response.json()

    def finish(token, row, state="sent"):
        response = db.rpc(
            "finish_scan_review_delivery",
            {
                "p_review_id": item["id"],
                "p_claim": token,
                "p_revision": row["revision"],
                "p_scan_run_id": row["scan_run_id"],
                "p_generation": row["github_generation"],
                "p_state": state,
                "p_code": None,
                "p_reason": None,
                "p_url": None,
            },
        )
        assert response.is_success, response.text
        return response.json()

    held = claim(first)
    assert held["revision"] == 1
    assert not claim(second)

    # A change of mind while sending: the holder may not record the old result and keeps the claim.
    success(
        owner.rest.rpc(
            "save_scan_review_decision", decision | {"p_reason": "Again", "p_revision": 1}
        )
    )
    assert finish(first, held) is False
    assert not claim(second)
    latest = claim(first)
    assert latest["revision"] == 2
    assert finish(first, latest) is True
    assert success(owner.get(review))["github_state"] == "sent"
    assert not claim(second)

    for person in (reviewer, outsider):
        assert person.rest.rpc("request_scan_review_delivery", retry).status_code == 403
        assert (
            person.rest.rpc(
                "claim_scan_review_delivery", {"p_review_id": item["id"], "p_claim": first}
            ).status_code
            == 403
        )
    assert (
        success(owner.rest.rpc("request_scan_review_delivery", retry))["github_state"] == "pending"
    )

    # The same content scanned again carries the decision over and queues it for the new scan.
    assert finish(first, claim(first)) is True
    newer = scan(2)
    carried = success(owner.get(review))
    assert (carried["scan_run_id"], carried["github_state"]) == (newer, "pending")


def test_only_identical_content_under_the_same_policy_is_sent_again(db, queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    scan(1)
    (item,) = success(owner.get(base))
    review = f"{base}/{item['id']}"
    success(
        owner.put(
            f"{review}/decision",
            json={
                "decision": "safe",
                "severity": "low",
                "reason": "Reviewed",
                "revision": 0,
                "scan_run_id": item["scan_run_id"],
            },
        )
    )

    def send():
        token = str(uuid4())
        claimed = db.rpc(
            "claim_scan_review_delivery", {"p_review_id": item["id"], "p_claim": token}
        ).json()
        if not claimed:
            return False
        done = db.rpc(
            "finish_scan_review_delivery",
            {
                "p_review_id": item["id"],
                "p_claim": token,
                "p_revision": claimed["revision"],
                "p_generation": claimed["github_generation"],
                "p_scan_run_id": claimed["scan_run_id"],
                "p_state": "sent",
                "p_code": None,
                "p_reason": None,
                "p_url": None,
            },
        )
        assert done.json() is True, done.text
        return True

    def resent():
        return [e for e in success(owner.get(f"{review}/events")) if e["kind"] == "resent"]

    send()
    assert resent() == []  # the reviewer's own decision is not an automatic one

    # The same content on a new commit: sent again, once, and written down as automatic.
    newer = scan(2, head="b" * 40)
    assert send() is True
    assert not send()
    assert scan(2, head="b" * 40) == newer  # the same attempt imported again
    assert not send()
    (event,) = resent()
    assert event["actor_id"] is None
    assert event["scan_run_id"] == newer
    assert (event["details"]["decision"], event["details"]["decided_by"]) == ("safe", owner.id)

    # One changed file, or the same content under a changed policy, needs a new decision.
    for run_id, changes in ((3, {"content": "b"}), (4, {"policy": "2"})):
        scan(run_id, **changes)
        (fresh,) = [r for r in success(owner.get(base)) if r["superseded_at"] is None]
        assert (fresh["decision"], fresh["github_state"]) == (None, None)
        assert not send()
    assert len(resent()) == 1


WITH_SCANNER_FINDING = {"category_counts": {"prompt-injection": 3, "scanner": 1}}


def decide(person, base, decision):
    (item,) = [r for r in success(person.get(base)) if r["superseded_at"] is None]
    body = {"decision": decision, "severity": "low", "reason": "Reviewed", "revision": 0}
    body["scan_run_id"] = item["scan_run_id"]
    if decision == "risky":
        body["risk_type_keys"] = ["other"]
    return success(person.put(f"{base}/{item['id']}/decision", json=body))


def current(person, base):
    (item,) = [r for r in success(person.get(base)) if r["superseded_at"] is None]
    return item


@pytest.mark.parametrize(
    "changed",
    [
        # A symlink or an outside SKILL.md is not in the content hash, only in these findings.
        WITH_SCANNER_FINDING,
        {"category_counts": {"prompt-injection": 4, "scanner": 0}},
        {"severity_counts": {"medium": 2, "high": 2}},
        {"scanner_version": "1.5.0"},
        {"rulepack_version": "2"},
        {"scanner_version": None},
        {"rulepack_version": None},
        {"severity_counts": {}},
        {"category_counts": {}},
        {"category_counts": {"prompt-injection": 3}},
    ],
)
def test_an_approval_is_not_reused_unless_the_findings_are_the_same(queue, changed):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    scan(1)
    approved = decide(owner, base, "safe")

    scan(2, head="b" * 40, **changed)
    fresh = current(owner, base)
    assert fresh["id"] != approved["id"]
    assert (fresh["decision"], fresh["github_state"]) == (None, None)

    # Back to the reviewed findings: the newest review, still undecided, is the one that counts.
    scan(3, head="c" * 40)
    assert current(owner, base)["decision"] is None


def test_an_approval_with_a_scanner_finding_is_never_reused(queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    scan(1, **WITH_SCANNER_FINDING)
    approved = decide(owner, base, "safe")

    scan(2, head="b" * 40, **WITH_SCANNER_FINDING)
    fresh = current(owner, base)
    assert (fresh["id"] != approved["id"], fresh["decision"]) == (True, None)


def test_a_risky_decision_is_still_reused_when_the_findings_differ(queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    scan(1)
    risky = decide(owner, base, "risky")

    scan(2, head="b" * 40, **WITH_SCANNER_FINDING)
    carried = current(owner, base)
    assert (carried["id"], carried["decision"]) == (risky["id"], "risky")


def save(person, base, review, decision, scan_run_id):
    body = {"decision": decision, "severity": "low", "reason": "Looked again"}
    body |= {"revision": review["revision"], "scan_run_id": scan_run_id}
    if decision == "risky":
        body["risk_type_keys"] = ["other"]
    return person.put(f"{base}/{review['id']}/decision", json=body)


def test_a_moved_risky_review_cannot_be_approved_from_the_old_scan(queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    seen = scan(1)
    decide(owner, base, "risky")
    newer = scan(2, head="b" * 40, **WITH_SCANNER_FINDING)
    moved = current(owner, base)

    # The page still shows scan 1. Nothing about the revision says the review moved.
    refused = save(owner, base, moved, "safe", seen)
    assert refused.status_code == 409, refused.text
    assert current(owner, base)["decision"] == "risky"

    approved = success(save(owner, base, moved, "safe", newer))
    assert (approved["decision"], approved["decision_scan_run_id"]) == ("safe", newer)


def test_an_undecided_review_overtaken_by_a_push_is_not_approved(queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    seen = scan(1)
    opened = current(owner, base)
    newer = scan(2, head="b" * 40)
    assert current(owner, base)["id"] == opened["id"]

    refused = save(owner, base, opened, "safe", seen)
    assert refused.status_code == 409, refused.text
    assert "newer scan" in refused.text
    assert current(owner, base)["decision"] is None
    assert success(save(owner, base, opened, "safe", newer))["decision_scan_run_id"] == newer


def test_an_older_approval_does_not_come_back_over_a_newer_one(queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    more = {"category_counts": {"prompt-injection": 4, "scanner": 0}}
    scan(1)
    first = decide(owner, base, "safe")
    scan(2, head="b" * 40, **more)
    second = decide(owner, base, "safe")
    assert second["id"] != first["id"]

    # Back to the first findings: they differ from the latest approval, so a person decides.
    scan(3, head="c" * 40)
    fresh = current(owner, base)
    assert fresh["id"] not in (first["id"], second["id"])
    assert (fresh["decision"], fresh["github_state"]) == (None, None)
