"""Stored policy versions: snapshots, lifecycle status, RLS, permissions, and trigger invariants."""


def _promote(team):
    membership = team.admin.membership_in(team.workspace, team.member)
    response = team.admin.members(
        "set-role", team.workspace, memberId=membership["id"], role="security_admin"
    )
    assert response.status_code == 200, response.text


def _refused(response) -> bool:
    return response.status_code in (401, 403)


def test_versions_capture_every_material_edit_and_track_status_per_version(team, db):
    team.admin.review(team.workspace, True)
    _promote(team)

    policy = team.admin.policy(
        team.workspace,
        name="SQL injection",
        description="Use bound parameters.",
        labels=["db"],
        status="active",
    )
    pid = policy["id"]
    path = f"/policies/{pid}"

    # v1 starts pending on create, then becomes active when approved.
    v1_initial = team.admin.get(f"{path}/versions/1", team.workspace)
    assert v1_initial.status_code == 200, v1_initial.text
    assert v1_initial.json()["status"] == "pending"
    assert v1_initial.json()["description"] == "Use bound parameters."
    assert v1_initial.json()["createdBy"] == team.admin.id
    assert v1_initial.json()["createdByName"] == team.admin.name

    assert (
        team.member.post(f"{path}/approve", team.workspace, json={"expectedVersion": 1}).status_code
        == 200
    )
    assert team.admin.get(f"{path}/versions/1", team.workspace).json()["status"] == "active"

    assert team.admin.post("/labels", team.workspace, json={"name": "backend"}).status_code == 201

    # Member edits v1 -> v2 waits for approval while v1 stays active with original text.
    edited_v2 = team.member.put(
        path,
        team.workspace,
        json={
            "name": "SQL injection",
            "description": "Use bound parameters in app code and scripts.",
            "labels": ["db", "backend"],
            "baseLabels": ["db"],
            "status": "active",
            "expectedVersion": 1,
        },
    )
    assert edited_v2.status_code == 200, edited_v2.text
    assert (edited_v2.json()["version"], edited_v2.json()["status"]) == (2, "pending")

    versions = team.admin.get(f"{path}/versions", team.workspace).json()
    assert [(v["version"], v["status"]) for v in versions] == [(2, "pending"), (1, "active")]
    assert versions[0]["description"] == "Use bound parameters in app code and scripts."
    assert versions[0]["createdBy"] == team.member.id
    assert versions[0]["createdByName"] == team.member.name
    assert versions[1]["description"] == "Use bound parameters."
    assert versions[1]["labels"] == ["db"]

    # Rejecting v2 updates only v2's status; v1 stays active.
    assert (
        team.admin.post(
            f"{path}/reject", team.workspace, json={"note": "Clarify scope", "expectedVersion": 2}
        ).status_code
        == 200
    )
    versions = team.admin.get(f"{path}/versions", team.workspace).json()
    assert [(v["version"], v["status"]) for v in versions] == [(2, "rejected"), (1, "active")]

    # Non-material edit (reordered labels) keeps version and writes no extra row.
    same = team.member.put(
        path,
        team.workspace,
        json={
            "name": "SQL injection",
            "description": "Use bound parameters in app code and scripts.",
            "labels": ["backend", "db"],
            "status": "pending",
            "expectedVersion": 2,
        },
    )
    assert same.status_code == 200, same.text
    assert same.json()["version"] == 2
    assert len(db.select("policy_versions", policy_id=pid)) == 2


def test_turning_review_off_updates_pending_version_status_to_draft(team):
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace, name="Review off test", status="active")
    assert (
        team.admin.get(f"/policies/{policy['id']}/versions/1", team.workspace).json()["status"]
        == "pending"
    )

    team.admin.review(team.workspace, False)
    assert (
        team.admin.get(f"/policies/{policy['id']}/versions/1", team.workspace).json()["status"]
        == "draft"
    )


def test_label_rename_keeps_version_and_preserves_historical_labels(team, db):
    label = team.admin.post("/labels", team.workspace, json={"name": "backend"}).json()
    policy = team.admin.policy(
        team.workspace,
        name="Labelled",
        description="Rule text",
        labels=["backend"],
        status="active",
    )
    pid = policy["id"]

    renamed = team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "platform"})
    assert renamed.status_code == 200, renamed.text

    current = next(
        item for item in team.admin.get("/policies", team.workspace).json() if item["id"] == pid
    )
    assert current["version"] == 1
    assert current["labels"] == ["platform"]
    assert db.select("policy_versions", policy_id=pid)[0]["labels"] == ["backend"]


def test_direct_material_update_without_version_bump_is_refused(team, db):
    policy = team.admin.policy(
        team.workspace, name="Guarded", description="Original", status="active"
    )

    bad = db.update("policies", {"description": "Silently overwritten"}, id=policy["id"])
    assert not bad.is_success, bad.text
    assert db.select("policies", id=policy["id"])[0]["description"] == "Original"
    assert db.select("policy_versions", policy_id=policy["id"])[0]["description"] == "Original"


def test_policy_versions_cannot_be_written_directly_or_read_across_workspaces(
    team, person, anon, db
):
    policy = team.admin.policy(
        team.workspace, name="Private", description="Secret rule", status="active"
    )
    pid = policy["id"]
    before = db.select("policy_versions", workspace_id=team.workspace)
    assert len(before) == 1

    # Direct client writes are revoked.
    assert _refused(
        team.admin.rest.insert(
            "policy_versions",
            {
                "workspace_id": team.workspace,
                "policy_id": pid,
                "version": 2,
                "name": "Forged",
                "status": "active",
            },
        )
    )
    assert _refused(
        team.admin.rest.update("policy_versions", {"description": "Tampered"}, policy_id=pid)
    )
    assert _refused(team.admin.rest.delete("policy_versions", policy_id=pid))
    assert _refused(
        team.member.rest.update("policy_versions", {"description": "Tampered"}, policy_id=pid)
    )

    # Another workspace cannot read via PostgREST or API.
    outsider = person("Outsider")
    other_ws = outsider.new_workspace("Elsewhere")
    assert outsider.rest.select("policy_versions", workspace_id=team.workspace) == []
    anon_resp = anon.http.get("policy_versions", params={"workspace_id": f"eq.{team.workspace}"})
    assert _refused(anon_resp) or anon_resp.json() == []

    assert outsider.get(f"/policies/{pid}/versions", team.workspace).status_code == 403
    assert outsider.get(f"/policies/{pid}/versions", other_ws).status_code == 404
    assert outsider.get(f"/policies/{pid}/versions/1", other_ws).status_code == 404

    # Cross-workspace FK cannot link a version row to another workspace.
    mismatched = db.insert(
        "policy_versions",
        {
            "workspace_id": other_ws,
            "policy_id": pid,
            "version": 2,
            "name": "Wrong workspace",
            "status": "active",
        },
    )
    assert not mismatched.is_success, mismatched.text
    assert db.select("policy_versions", workspace_id=team.workspace) == before


def test_deleting_a_policy_cascades_to_its_versions(team, db):
    policy = team.admin.policy(team.workspace, name="Temporary", status="active")
    pid = policy["id"]
    assert db.select("policy_versions", policy_id=pid)

    assert team.admin.delete(f"/policies/{pid}", team.workspace).status_code == 204
    assert db.select("policy_versions", policy_id=pid) == []
