"""The delivery state of a decision: queued by the database, sent by one holder at a time."""

from uuid import uuid4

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
