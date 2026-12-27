"""The policy export against the real database: row security, the history written by the workflow
functions, and the audit entry the migration allows."""

import json

from tests.integration.test_audit_log import empty, entries, set_role


def export(person, workspace: str, **body):
    return person.post("/policies/export", workspace, json=body)


def test_approvals_and_their_notes_are_in_the_file_and_the_export_is_recorded(team):
    team.admin.review(team.workspace, True)
    set_role(team, team.member, "security_admin")
    policy = team.member.policy(team.workspace, name="Access reviews", status="draft")
    path = f"/policies/{policy['id']}"
    for person, step, note in (
        (team.member, "submit", "Shorter deadline."),
        (team.admin, "approve", "Agreed."),
    ):
        response = person.post(
            f"{path}/{step}", team.workspace, json={"note": note, "expectedVersion": 1}
        )
        assert response.status_code == 200, response.text
    empty(team.workspace)

    response = export(team.member, team.workspace)

    assert response.status_code == 200, response.text
    text = response.text
    assert "## 1. Access reviews\n" in text
    assert "**Member** asked for approval of version 1" in text
    assert "**Admin** approved version 1" in text
    assert text.index("Shorter deadline.") < text.index("Agreed.")
    (entry,) = entries(team.workspace)
    assert (entry["action"], entry["category"]) == ("policy.exported", "policies")
    assert (entry["actor_id"], entry["actor_role"]) == (team.member.id, "security_admin")
    assert entry["details"] == {"count": 1, "total": 1, "selection": "all", "missing": 0}
    listed = team.admin.get(
        f"/workspaces/{team.workspace}/audit-log", params={"category": "policies"}
    )
    assert [item["action"] for item in listed.json()["items"]] == ["policy.exported"]


def test_only_the_workspaces_own_owner_and_security_admins_export_its_policies(team, person):
    team.admin.policy(team.workspace, name="Ours")
    outsider = person("Outsider")
    elsewhere = outsider.new_workspace("Elsewhere")
    theirs = outsider.policy(elsewhere, name="Rival plan", description="Rival text")
    empty(team.workspace)

    assert export(team.member, team.workspace).status_code == 403
    assert export(outsider, team.workspace).status_code == 403
    assert entries(team.workspace) == []

    assert export(team.admin, team.workspace, policyIds=[theirs["id"]]).status_code == 404
    ours = team.admin.get("/policies", team.workspace).json()[0]["id"]
    response = export(team.admin, team.workspace, policyIds=[ours, theirs["id"]])
    assert response.status_code == 200, response.text
    assert response.headers["x-policies-missing"] == "1"
    assert "Ours" in response.text and "Rival" not in response.text
    assert "Rival" not in json.dumps(entries(team.workspace))
