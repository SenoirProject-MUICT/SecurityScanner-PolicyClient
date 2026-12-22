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
    with pytest.raises(ValidationError):
        ReviewDecisionInput.model_validate(data | fields)
