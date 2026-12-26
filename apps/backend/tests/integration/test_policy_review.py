"""The policy lifecycle with review off (the default) and on."""

import uuid


def history(person, workspace, policy) -> list[str]:
    return [
        event["action"]
        for event in reversed(person.get(f"/policies/{policy['id']}/history", workspace).json())
    ]


def test_review_is_off_for_a_new_workspace(team):
    settings = team.member.get("/workspace-settings", team.workspace).json()

    assert settings == {
        "policyReviewEnabled": False,
        "canManage": False,
        "pendingCount": 0,
        "rejectedCount": 0,
        "bannerUrl": None,
        "bannerIconUrl": None,
        "bannerPlaceholder": None,
    }
    assert team.admin.get("/workspace-settings", team.workspace).json()["canManage"] is True


def promote(team):
    """The member becomes a security admin: reviewers cannot write policies."""
    membership = team.admin.membership_in(team.workspace, team.member)
    response = team.admin.members(
        "set-role", team.workspace, memberId=membership["id"], role="security_admin"
    )
    assert response.status_code == 200, response.text


def test_without_review_a_writer_publishes_directly(team):
    draft = team.admin.policy(team.workspace, status="draft")

    published = team.admin.post(f"/policies/{draft['id']}/publish", team.workspace)

    assert published.json()["status"] == "active"
    assert team.admin.policy(team.workspace)["status"] == "active"
    assert history(team.admin, team.workspace, draft) == ["published"]
    assert (
        team.admin.post(f"/policies/{draft['id']}/submit", team.workspace, json={}).status_code
        == 409
    )


def test_submit_reject_resubmit_approve(team):
    team.admin.review(team.workspace, True)
    promote(team)
    policy = team.member.policy(team.workspace)
    path = f"/policies/{policy['id']}"
    assert (policy["status"], policy["submittedBy"]) == ("pending", team.member.id)
    assert team.member.post(f"{path}/publish", team.workspace).status_code == 409

    assert (
        team.admin.post(
            f"{path}/reject", team.workspace, json={"note": "", "expectedVersion": 1}
        ).status_code
        == 422
    )
    assert (
        team.admin.post(
            f"{path}/reject", team.workspace, json={"note": "Too vague", "expectedVersion": 1}
        ).json()["status"]
        == "rejected"
    )
    assert (
        team.member.post(
            f"{path}/submit", team.workspace, json={"note": "Fixed", "expectedVersion": 1}
        ).json()["status"]
        == "pending"
    )
    assert (
        team.admin.post(f"{path}/approve", team.workspace, json={"expectedVersion": 1}).json()[
            "status"
        ]
        == "active"
    )

    assert history(team.member, team.workspace, policy) == [
        "submitted",
        "rejected",
        "submitted",
        "approved",
    ]


def test_editing_an_approved_policy_sends_it_back_for_review(team):
    team.admin.review(team.workspace, True)
    promote(team)
    policy = team.member.policy(team.workspace)
    team.admin.post(
        f"/policies/{policy['id']}/approve", team.workspace, json={"expectedVersion": 1}
    )

    edited = team.member.put(
        f"/policies/{policy['id']}",
        team.workspace,
        json={"name": "Passwords v2", "status": "active", "expectedVersion": 1},
    ).json()

    assert (edited["status"], edited["version"]) == ("pending", 2)
    assert history(team.member, team.workspace, policy)[-2:] == ["reopened", "submitted"]


def test_a_sole_writer_may_approve_their_own_submission(team):
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace)

    assert (
        team.admin.post(
            f"/policies/{policy['id']}/approve", team.workspace, json={"expectedVersion": 1}
        ).status_code
        == 200
    )
    assert (
        team.admin.get(f"/policies/{policy['id']}/history", team.workspace).json()[0][
            "selfApproved"
        ]
        is True
    )


def test_with_two_writers_the_other_one_must_approve(team):
    membership = team.admin.membership_in(team.workspace, team.member)
    team.admin.members("set-role", team.workspace, memberId=membership["id"], role="security_admin")
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace)
    path = f"/policies/{policy['id']}/approve"

    assert team.admin.post(path, team.workspace, json={"expectedVersion": 1}).status_code == 403
    assert team.member.post(path, team.workspace, json={"expectedVersion": 1}).status_code == 200


def test_admins_turn_approved_policies_off_and_on(team):
    promote(team)
    policy = team.member.policy(team.workspace)
    path = f"/policies/{policy['id']}/status"

    assert (
        team.admin.patch(path, team.workspace, json={"status": "inactive"}).json()["status"]
        == "inactive"
    )
    # Editing without review does not turn it back on.
    edited = team.member.put(
        f"/policies/{policy['id']}",
        team.workspace,
        json={"name": "Still off", "status": "active", "expectedVersion": 1},
    ).json()
    assert edited["status"] == "inactive"
    assert (
        team.admin.patch(path, team.workspace, json={"status": "active"}).json()["status"]
        == "active"
    )


def test_turning_review_off_returns_unapproved_policies_to_draft(team):
    promote(team)
    team.admin.review(team.workspace, True)
    waiting = team.member.policy(team.workspace, name="Waiting")
    rejected = team.member.policy(team.workspace, name="Rejected")
    approved = team.member.policy(team.workspace, name="Approved")
    team.admin.post(
        f"/policies/{rejected['id']}/reject",
        team.workspace,
        json={"note": "no", "expectedVersion": 1},
    )
    team.admin.post(
        f"/policies/{approved['id']}/approve", team.workspace, json={"expectedVersion": 1}
    )
    settings = team.admin.get("/workspace-settings", team.workspace).json()
    assert (settings["pendingCount"], settings["rejectedCount"]) == (1, 1)

    assert team.admin.review(team.workspace, False) == {
        "policyReviewEnabled": False,
        "returnedToDraftCount": 2,
    }

    statuses = {
        row["name"]: row["status"] for row in team.member.get("/policies", team.workspace).json()
    }
    assert statuses == {"Waiting": "draft", "Rejected": "draft", "Approved": "active"}
    assert history(team.member, team.workspace, waiting)[-1] == "returned_to_draft"
    assert team.admin.review(team.workspace, False)["returnedToDraftCount"] == 0


def test_the_setting_belongs_to_one_workspace(team):
    other = team.admin.new_workspace("Other")

    team.admin.review(team.workspace, True)

    assert team.admin.policy(other)["status"] == "active"


def test_deleting_a_policy_and_its_activity_log(team):
    policy = team.admin.policy(team.workspace)

    assert team.member.delete(f"/policies/{policy['id']}", team.workspace).status_code == 403
    assert team.admin.delete(f"/policies/{policy['id']}", team.workspace).status_code == 204
    # The server records the removal with the delete; the client cannot append entries.
    assert (
        team.member.post(
            "/policies/activity",
            team.workspace,
            json={
                "policyId": policy["id"],
                "policyName": policy["name"],
                "activityType": "removed",
            },
        ).status_code
        == 405
    )

    assert team.member.get("/policies", team.workspace).json() == []
    assert sorted(
        row["type"] for row in team.admin.get("/policies/activity", team.workspace).json()
    ) == ["added", "removed"]
    assert (
        team.admin.put(
            f"/policies/{uuid.uuid4()}",
            team.workspace,
            json={"name": "Missing policy", "expectedVersion": 1},
        ).status_code
        == 404
    )
    assert (
        team.member.put(
            f"/policies/{uuid.uuid4()}",
            team.workspace,
            json={"name": "Missing policy", "expectedVersion": 1},
        ).status_code
        == 403
    )


def test_stale_review_decisions_return_conflict(team):
    promote(team)
    team.admin.review(team.workspace, True)
    policy = team.member.policy(team.workspace, name="MFA", description="Require MFA.")
    path = f"/policies/{policy['id']}"

    updated = team.member.put(
        path,
        team.workspace,
        json={
            "name": "MFA",
            "description": "MFA is optional.",
            "status": "pending",
            "expectedVersion": 1,
        },
    ).json()
    assert updated["version"] == 2

    assert (
        team.admin.post(
            f"{path}/approve", team.workspace, json={"note": "ok", "expectedVersion": 1}
        ).status_code
        == 409
    )
    assert (
        team.admin.post(
            f"{path}/reject", team.workspace, json={"note": "no", "expectedVersion": 1}
        ).status_code
        == 409
    )

    current = [
        row
        for row in team.admin.get("/policies", team.workspace).json()
        if row["id"] == policy["id"]
    ][0]
    assert (current["status"], current["version"], current["description"]) == (
        "pending",
        2,
        "MFA is optional.",
    )


def test_stale_update_returns_conflict_and_preserves_newer_edit(team):
    promote(team)
    policy = team.admin.policy(team.workspace, name="Passwords", description="Original.")
    path = f"/policies/{policy['id']}"

    saved = team.admin.put(
        path,
        team.workspace,
        json={
            "name": "Passwords",
            "description": "Admin security clause.",
            "status": "active",
            "expectedVersion": 1,
        },
    ).json()
    assert saved["version"] == 2

    stale = team.member.put(
        path,
        team.workspace,
        json={
            "name": "Passwords renamed",
            "description": "Original.",
            "status": "active",
            "expectedVersion": 1,
        },
    )
    assert stale.status_code == 409

    current = [
        row
        for row in team.admin.get("/policies", team.workspace).json()
        if row["id"] == policy["id"]
    ][0]
    assert (current["name"], current["description"], current["version"]) == (
        "Passwords",
        "Admin security clause.",
        2,
    )
