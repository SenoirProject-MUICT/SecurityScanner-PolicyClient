"""Input a client could send by mistake must get a 4xx answer, not "Internal server error"."""

from uuid import uuid4

import pytest


@pytest.mark.parametrize(
    "values",
    [
        {"effectiveFrom": ""},
        {"effectiveFrom": "0000-01-01"},
        {"effectiveFrom": "next week"},
        {"effectiveFrom": "2026-02-01", "effectiveUntil": "2026-01-01"},
    ],
    ids=["empty-date", "year-zero", "not-a-date", "ends-before-it-starts"],
)
def test_bad_policy_dates(team, values):
    response = team.member.post(
        "/policies", team.workspace, json={"name": "Dates", "status": "draft", **values}
    )

    assert response.status_code == 422


def test_nul_character_is_rejected(team):
    response = team.member.post(
        "/policies",
        team.workspace,
        json={"name": "Policy", "description": "bad\x00text", "status": "draft"},
    )
    assert response.status_code == 422


def test_a_malformed_identifier(team):
    assert team.admin.get("/policies", "not-a-uuid").status_code in (400, 404, 422)
    assert team.admin.get("/policies/not-a-uuid/history", team.workspace).status_code in (
        400,
        404,
        422,
    )
    assert team.admin.get("/review-requests/not-a-uuid", team.workspace).status_code in (400, 404)


def test_unknown_label_returns_404(team):
    missing = str(uuid4())
    assert (
        team.admin.patch(f"/labels/{missing}", team.workspace, json={"name": "Updated"}).status_code
        == 404
    )
    assert team.admin.delete(f"/labels/{missing}", team.workspace).status_code == 404


def test_non_member_label_and_activity_return_403(team):
    assert team.outsider.post("/labels", team.workspace, json={"name": "Sneaky"}).status_code == 403
    assert (
        team.outsider.post(
            "/policies/activity",
            team.workspace,
            json={"policyId": str(uuid4()), "policyName": "X", "activityType": "added"},
        ).status_code
        == 403
    )


def test_activity_with_non_uuid_policy_id_returns_422(team):
    assert (
        team.member.post(
            "/policies/activity",
            team.workspace,
            json={"policyId": "abc", "policyName": "X", "activityType": "added"},
        ).status_code
        == 422
    )
