"""Policy severity against a real database: defaults, versions, review, filters and API keys."""

import pytest
from fastapi.testclient import TestClient

from policydesk_api.main import app


@pytest.fixture
def https(api):
    """Keys are refused on plain HTTP from another machine."""
    return TestClient(app, base_url="https://testserver")


def _promote(team):
    membership = team.admin.membership_in(team.workspace, team.member)
    response = team.admin.members(
        "set-role", team.workspace, memberId=membership["id"], role="security_admin"
    )
    assert response.status_code == 200, response.text


def _body(policy: dict, **changes) -> dict:
    return {
        "name": policy["name"],
        "description": policy["description"],
        "labels": policy["labels"],
        "status": "active",
        "expectedVersion": policy["version"],
        **changes,
    }


def test_severity_defaults_validates_and_is_stored_by_the_database(team, db):
    default = team.admin.policy(team.workspace, name="Default")
    assert default["severity"] == "medium"
    for value in ("low", "medium", "high"):
        assert team.admin.policy(team.workspace, name=value, severity=value)["severity"] == value

    for value in ("HIGH", "critical", "", None):
        refused = team.admin.post(
            "/policies", team.workspace, json={"name": "Bad", "severity": value}
        )
        assert refused.status_code == 422, f"{value!r}: {refused.text}"

    # The column itself refuses other values and null, whoever writes it.
    for value in ("critical", None):
        assert not db.update("policies", {"severity": value}, id=default["id"]).is_success
    # A severity change that skips the version is refused like any other material edit.
    assert not db.update("policies", {"severity": "high"}, id=default["id"]).is_success


def test_a_severity_change_is_reviewed_versioned_and_an_omitted_one_is_kept(team):
    team.admin.review(team.workspace, True)
    _promote(team)
    policy = team.admin.policy(team.workspace, name="MFA", severity="low")
    path = f"/policies/{policy['id']}"
    approved = team.member.post(f"{path}/approve", team.workspace, json={"expectedVersion": 1})
    assert approved.status_code == 200, approved.text

    raised = team.member.put(path, team.workspace, json=_body(policy, severity="high"))
    assert raised.status_code == 200, raised.text
    assert (raised.json()["severity"], raised.json()["version"], raised.json()["status"]) == (
        "high",
        2,
        "pending",
    )
    versions = team.admin.get(f"{path}/versions", team.workspace).json()
    assert [(v["version"], v["severity"]) for v in versions] == [(2, "high"), (1, "low")]

    kept = team.member.put(
        path, team.workspace, json=_body(raised.json(), description="Every account.")
    )
    assert kept.status_code == 200, kept.text
    assert (kept.json()["severity"], kept.json()["version"]) == ("high", 3)
    assert team.admin.get(f"{path}/versions/3", team.workspace).json()["severity"] == "high"

    final = team.admin.post(f"{path}/approve", team.workspace, json={"expectedVersion": 3})
    assert final.status_code == 200, final.text
    assert (final.json()["severity"], final.json()["status"]) == ("high", "active")


def test_both_key_endpoints_carry_severity_and_the_hash_follows_it(team, https):
    high = team.admin.policy(team.workspace, name="High", severity="high")
    team.admin.policy(team.workspace, name="Low", severity="low")

    def key(scope: str) -> dict:
        response = team.admin.post(
            "/api-keys", team.workspace, json={"name": scope, "scopes": [scope]}
        )
        assert response.status_code == 201, response.text
        return {"Authorization": f"Bearer {response.json()['key']}"}

    base = f"/api/v1/workspaces/{team.workspace}"
    read, scanner = key("policies:read"), key("scanner:policies:read")

    listed = https.get(f"{base}/policies", headers=read)
    assert listed.status_code == 200, listed.text
    assert {p["name"]: p["severity"] for p in listed.json()["items"]} == {
        "High": "high",
        "Low": "low",
    }
    filtered = https.get(f"{base}/policies", headers=read, params={"severity": "high"}).json()
    assert ([p["name"] for p in filtered["items"]], filtered["total"]) == (["High"], 1)

    first = https.get(f"{base}/scanner/policies", headers=scanner)
    assert first.status_code == 200, first.text
    assert {p["name"]: p["severity"] for p in first.json()["policies"]} == {
        "High": "high",
        "Low": "low",
    }

    changed = team.admin.put(
        f"/policies/{high['id']}", team.workspace, json=_body(high, severity="medium")
    )
    assert changed.status_code == 200, changed.text
    second = https.get(
        f"{base}/scanner/policies",
        headers={**scanner, "If-None-Match": first.headers["etag"]},
    )
    assert second.status_code == 200
    assert second.json()["contentHash"] != first.json()["contentHash"]
