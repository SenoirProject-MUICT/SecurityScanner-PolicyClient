import pytest
from pydantic import ValidationError

from policydesk_api.main import app

BASE = "/api/v1/workspaces/{workspace_id}"


def test_scan_review_routes_publish_typed_openapi_contract():
    paths = app.openapi()["paths"]
    assert {"get"} <= paths[f"{BASE}/scan-reviews"].keys()
    decision = paths[f"{BASE}/scan-reviews/{{review_id}}/decision"]["put"]
    assert decision["requestBody"]["required"]
    assert {"403", "404", "409", "422"} <= decision["responses"].keys()
    assert {"get", "post"} <= paths[f"{BASE}/scan-risk-types"].keys()


SHOWN_SCAN = "00000000-0000-0000-0000-000000000001"


@pytest.mark.parametrize(
    "fields",
    [
        {"reason": " \n\t "},
        {"decision": "risky", "risk_type_keys": []},
        {"decision": "risky", "risk_type_keys": ["other", "other"]},
        {"decision": "safe", "risk_type_keys": ["other"]},
        {"severity": "urgent"},
    ],
)
def test_review_decision_rejects_invalid_labels(fields):
    from policydesk_api.schemas.scan_reviews import ReviewDecisionInput

    data = {"decision": "safe", "severity": "info", "reason": "Reviewed", "revision": 0}
    data["scan_run_id"] = SHOWN_SCAN
    ReviewDecisionInput.model_validate(data)
    with pytest.raises(ValidationError):
        ReviewDecisionInput.model_validate(data | fields)


def _review_row(**changes):
    from uuid import uuid4

    from policydesk_api.schemas.scan_reviews import ScanReview

    row = {name: None for name in ScanReview.model_fields}
    row |= {
        "id": str(uuid4()),
        "workspace_id": str(uuid4()),
        "repository_id": str(uuid4()),
        "scan_run_id": str(uuid4()),
        "risk_type_keys": [],
        "revision": 1,
        "created_at": "2026-12-22T00:00:00Z",
    }
    return row | changes


@pytest.mark.parametrize(
    ("method", "path", "body", "operation"),
    [
        (
            "put",
            "decision",
            {
                "decision": "safe",
                "severity": "info",
                "reason": "Reviewed",
                "revision": 0,
                "scan_run_id": SHOWN_SCAN,
            },
            "save_scan_review_decision",
        ),
        ("post", "github", None, "request_scan_review_delivery"),
    ],
)
def test_a_decision_and_a_retry_are_recorded_first_and_sent_after_the_answer(
    monkeypatch, method, path, body, operation
):
    from unittest.mock import Mock

    from fastapi.testclient import TestClient

    from policydesk_api.api.dependencies import get_current_user
    from policydesk_api.services import scan_review_delivery, scan_reviews

    row = _review_row(github_state="pending")
    order = []
    monkeypatch.setattr(scan_reviews, "require_security_admin_or_owner", Mock())
    monkeypatch.setattr(
        scan_reviews.repository,
        "review_rpc",
        lambda _client, name, params: order.append((name, params["p_workspace_id"])) or row,
    )
    monkeypatch.setattr(
        scan_review_delivery, "deliver", lambda review_id: order.append(("deliver", review_id))
    )
    app.dependency_overrides[get_current_user] = lambda: Mock(id="user")
    try:
        response = TestClient(app).request(
            method,
            f"/api/v1/workspaces/{row['workspace_id']}/scan-reviews/{row['id']}/{path}",
            json=body,
        )
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    assert response.json()["github_state"] == "pending"
    assert order == [(operation, row["workspace_id"]), ("deliver", row["id"])]


def test_only_a_reviewer_of_the_workspace_may_ask_to_send_again(monkeypatch):
    from unittest.mock import Mock

    from fastapi import HTTPException

    from policydesk_api.services import scan_reviews

    monkeypatch.setattr(
        scan_reviews, "require_security_admin_or_owner", Mock(side_effect=HTTPException(403))
    )
    rpc = Mock()
    monkeypatch.setattr(scan_reviews.repository, "review_rpc", rpc)
    with pytest.raises(HTTPException) as refused:
        scan_reviews.send_again(Mock(), "workspace", "review")
    assert refused.value.status_code == 403
    rpc.assert_not_called()


def test_a_decision_must_name_the_scan_the_reviewer_saw():
    from policydesk_api.schemas.scan_reviews import ReviewDecisionInput

    data = {"decision": "safe", "severity": "info", "reason": "Reviewed", "revision": 0}
    with pytest.raises(ValidationError, match="scan_run_id"):
        ReviewDecisionInput.model_validate(data)
