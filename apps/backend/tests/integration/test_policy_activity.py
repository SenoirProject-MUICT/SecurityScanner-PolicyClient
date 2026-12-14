"""Policy activity is written by the server with each change, and nothing else can write it."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest


def refused(response) -> bool:
    return response.status_code in (401, 403, 42501)


@pytest.fixture(autouse=True)
def writer(team):
    """The member persona authors policies here, so they must be a security admin:
    reviewers are strictly read-only."""
    membership = team.admin.membership_in(team.workspace, team.member)
    response = team.admin.members(
        "set-role", team.workspace, memberId=membership["id"], role="security_admin"
    )
    assert response.status_code == 200, response.text


def rows_for(person, workspace, policy_id=None) -> list[dict]:
    rows = person.get("/policies/activity", workspace).json()
    return [row for row in rows if policy_id is None or row["policyId"] == policy_id]


def types(rows) -> list[str]:
    return sorted(row["type"] for row in rows)


def utc_today() -> str:
    return datetime.now(UTC).date().isoformat()


def test_the_client_activity_write_route_is_gone(team, person):
    outsider = person("Outsider")
    forged = {
        "policyId": str(uuid.uuid4()),
        "policyName": "Never existed",
        "activityType": "removed",
    }

    # Reading history keeps working; writing it through the API does not, for anyone.
    assert team.member.get("/policies/activity", team.workspace).status_code == 200
    for who in (team.member, team.admin, outsider):
        assert who.post("/policies/activity", team.workspace, json=forged).status_code == 405


def test_members_cannot_insert_activity_rows_directly(team, person, db):
    policy = team.member.policy(team.workspace, name="Real policy")
    forged = {
        "workspace_id": team.workspace,
        "owner_id": team.member.id,
        "policy_id": policy["id"],
        "policy_name": "Forged name",
        "activity_type": "removed",
    }

    for who in (team.member, person("Outsider")):
        assert refused(who.rest.insert("policy_activity", forged)), "the insert went through"

    rows = db.select("policy_activity", policy_id=policy["id"])
    assert [row["policy_name"] for row in rows] == ["Real policy"]


def test_each_change_writes_exactly_one_entry(team, db):
    draft = team.member.post(
        "/policies",
        team.workspace,
        json={"name": "Lifecycle", "status": "draft"},
    ).json()

    assert types(rows_for(team.member, team.workspace, draft["id"])) == ["added", "draft"]

    # Saving the draft as a published policy (review is off) records no extra status entry.
    published = team.member.put(
        f"/policies/{draft['id']}",
        team.workspace,
        json={
            "name": "Lifecycle",
            "description": "",
            "labels": [],
            "status": "active",
            "expectedVersion": 1,
        },
    ).json()
    assert published["status"] == "active"
    assert types(rows_for(team.member, team.workspace, draft["id"])) == ["added", "draft"]

    # An edit that adds a future start date records the policy as scheduled, once.
    tomorrow = (datetime.now(UTC).date() + timedelta(days=1)).isoformat()
    team.member.put(
        f"/policies/{draft['id']}",
        team.workspace,
        json={
            "name": "Lifecycle",
            "description": "",
            "labels": [],
            "status": "active",
            "effectiveFrom": tomorrow,
            "effectiveUntil": tomorrow,
            "expectedVersion": 1,
        },
    )
    assert types(rows_for(team.member, team.workspace, draft["id"])) == [
        "added",
        "draft",
        "scheduled",
    ]

    assert team.admin.delete(f"/policies/{draft['id']}", team.workspace).status_code == 204
    assert types(rows_for(team.member, team.workspace, draft["id"])) == [
        "added",
        "draft",
        "removed",
        "scheduled",
    ]

    every_row = db.select("policy_activity", policy_id=draft["id"])
    assert {row["policy_name"] for row in every_row} == {"Lifecycle"}
    assert {row["owner_id"] for row in every_row} == {team.member.id, team.admin.id}


def test_the_users_local_date_decides_scheduled_not_the_servers(team):
    # A member in Asia/Bangkok after midnight saves a policy for their own today:
    # their local date is already tomorrow in UTC terms.
    local_today = (datetime.now(UTC).date() + timedelta(days=1)).isoformat()

    starts_today = team.member.post(
        "/policies",
        team.workspace,
        json={
            "name": "Starts today",
            "status": "active",
            "effectiveFrom": local_today,
            "effectiveUntil": local_today,
            "localDate": local_today,
        },
    ).json()

    assert types(rows_for(team.member, team.workspace, starts_today["id"])) == ["added"]

    # Without a local date the server falls back to its own UTC date, which is yesterday here.
    starts_today_utc = team.member.post(
        "/policies",
        team.workspace,
        json={
            "name": "Starts today, no date sent",
            "status": "active",
            "effectiveFrom": local_today,
            "effectiveUntil": local_today,
        },
    ).json()

    assert types(rows_for(team.member, team.workspace, starts_today_utc["id"])) == [
        "added",
        "scheduled",
    ]


def test_an_implausible_local_date_falls_back_to_the_servers_date(team):
    tomorrow = (datetime.now(UTC).date() + timedelta(days=1)).isoformat()
    response = team.member.post(
        "/policies",
        team.workspace,
        json={
            "name": "Far-off clock",
            "status": "active",
            "effectiveFrom": tomorrow,
            "effectiveUntil": tomorrow,
            "localDate": "2020-01-01",
        },
    )

    # The implausible date is ignored, so the server's UTC date decides: tomorrow is scheduled.
    assert response.status_code == 201
    assert types(rows_for(team.member, team.workspace, response.json()["id"])) == [
        "added",
        "scheduled",
    ]
    assert (
        team.member.post(
            "/policies",
            team.workspace,
            json={"name": "Broken date", "status": "active", "localDate": "yesterday"},
        ).status_code
        == 422
    )


def test_submitting_and_rejecting_write_no_activity(team):
    team.admin.review(team.workspace, True)
    policy = team.member.policy(team.workspace, name="Under review")

    assert types(rows_for(team.member, team.workspace, policy["id"])) == ["added"]

    team.member.post(
        f"/policies/{policy['id']}/submit",
        team.workspace,
        json={"note": "please", "expectedVersion": 1},
    )
    assert types(rows_for(team.member, team.workspace, policy["id"])) == ["added"]

    team.admin.post(
        f"/policies/{policy['id']}/reject",
        team.workspace,
        json={"note": "vague", "expectedVersion": 1},
    )
    assert types(rows_for(team.member, team.workspace, policy["id"])) == ["added"]


def test_only_the_workspaces_members_can_read_activity(team, person):
    outsider = person("Outsider")

    assert outsider.get("/policies/activity", team.workspace).status_code == 403
