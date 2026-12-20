"""Real-DB integration tests for GET /api/v1/workspaces/{workspace_id}/policies."""

import pytest

pytestmark = pytest.mark.integration

ON_DATE = "2026-12-20"


def test_external_policies_date_window_and_pagination_against_db(person):
    owner = person("Owner")
    workspace = owner.new_workspace("External policies")

    unbounded = owner.policy(workspace, name="Unbounded active")
    starts_today = owner.policy(workspace, name="Starts today", effectiveFrom=ON_DATE)
    ends_today = owner.policy(workspace, name="Ends today", effectiveUntil=ON_DATE)
    owner.policy(workspace, name="Scheduled future", effectiveFrom="2026-12-21")
    owner.policy(workspace, name="Expired past", effectiveUntil="2026-12-19")
    owner.policy(workspace, name="Draft policy", status="draft")

    response = owner.get(
        f"/workspaces/{workspace}/policies",
        workspace,
        params={"on": ON_DATE, "limit": 50, "offset": 0},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total"] == 3
    assert {item["id"] for item in body["items"]} == {
        unbounded["id"],
        starts_today["id"],
        ends_today["id"],
    }

    # Offset past end returns 200 with empty items and the real total (no PGRST103 500).
    past_end = owner.get(
        f"/workspaces/{workspace}/policies",
        workspace,
        params={"on": ON_DATE, "limit": 10, "offset": 100},
    )
    assert past_end.status_code == 200, past_end.text
    assert past_end.json() == {"items": [], "limit": 10, "offset": 100, "total": 3}

    # status=inactive filters stored status only; expired-but-active rows are not included.
    inactive = owner.get(
        f"/workspaces/{workspace}/policies",
        workspace,
        params={"status": "inactive", "on": ON_DATE},
    )
    assert inactive.status_code == 200, inactive.text
    assert inactive.json() == {"items": [], "limit": 50, "offset": 0, "total": 0}
