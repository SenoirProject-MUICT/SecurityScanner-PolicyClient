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


def test_broken_emoji_surrogate_is_rejected(team):
    headers = {
        "Authorization": f"Bearer {team.member.token}",
        "Content-Type": "application/json",
    }
    for path in ("/api/v1/policies", "/api/v1/labels"):
        response = team.member.api.request(
            "POST",
            path,
            params={"workspace_id": team.workspace},
            content=b'{"name":"Bad \\ud83d","status":"draft"}',
            headers=headers,
        )
        assert response.status_code == 422, response.text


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


def test_non_member_label_returns_403_and_activity_writes_are_gone(team, person):
    outsider = person("Outsider")
    assert outsider.post("/labels", team.workspace, json={"name": "Sneaky"}).status_code == 403

    # The server records activity as part of each policy change; nobody can append entries.
    forged = {"policyId": str(uuid4()), "policyName": "X", "activityType": "added"}
    for who in (team.member, team.admin, outsider):
        assert who.post("/policies/activity", team.workspace, json=forged).status_code == 405


def test_activity_with_non_uuid_policy_id_is_no_longer_accepted(team):
    assert (
        team.member.post(
            "/policies/activity",
            team.workspace,
            json={"policyId": "abc", "policyName": "X", "activityType": "added"},
        ).status_code
        == 405
    )
