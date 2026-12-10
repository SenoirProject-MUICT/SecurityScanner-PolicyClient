"""Input a client could send by mistake must get a 4xx answer, not "Internal server error"."""

import pytest


@pytest.mark.xfail(
    reason="BUG: policy dates are not validated by the API, so the database error becomes a 500",
    raises=AssertionError,
)
@pytest.mark.parametrize(
    "values",
    [
        {"effectiveFrom": "next week"},
        {"effectiveFrom": "2026-02-01", "effectiveUntil": "2026-01-01"},
    ],
    ids=["not-a-date", "ends-before-it-starts"],
)
def test_bad_policy_dates(team, values):
    response = team.member.post(
        "/policies", team.workspace, json={"name": "Dates", "status": "draft", **values}
    )

    assert response.status_code == 422


@pytest.mark.xfail(
    reason="BUG: a non-UUID identifier reaches Postgres and becomes a 500", raises=AssertionError
)
def test_a_malformed_identifier(team):
    assert team.admin.get("/policies", "not-a-uuid").status_code in (400, 404, 422)
