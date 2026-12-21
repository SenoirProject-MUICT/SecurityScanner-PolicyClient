import pytest

from policydesk_api.services import notifications

PREFERENCES = "/me/notifications/preferences"
PREFERENCES_TABLE = "user_notification_preferences"
RULES_TABLE = "workspace_notification_rules"
CONNECTION_LOST = "workspace.github_connection_lost"


def test_preferences_are_private_and_account_is_locked(person, db):
    ada, bob = person("Ada"), person("Bob")
    defaults = {"app": True, "workspace": True, "account": True, "lockedCategories": ["account"]}
    response = ada.get(PREFERENCES)
    assert response.status_code == 200, response.text
    assert response.json() == defaults
    payload = {"app": False, "workspace": False}
    for extra in ({"account": False}, {"userId": bob.id}):
        assert ada.put(PREFERENCES, json=payload | extra).status_code == 422
    assert ada.put(PREFERENCES, json=payload).json() == defaults | payload
    assert bob.get(PREFERENCES).json() == defaults
    assert bob.rest.select(PREFERENCES_TABLE, order="user_id", user_id=ada.id) == []
    assert not bob.rest.update(PREFERENCES_TABLE, {"app_enabled": True}, user_id=ada.id).is_success
    assert not ada.rest.update(PREFERENCES_TABLE, {"app_enabled": True}, user_id=ada.id).is_success
    assert not bob.rest.insert(PREFERENCES_TABLE, {"user_id": bob.id}).is_success
    assert not db.select(PREFERENCES_TABLE, order="user_id", user_id=bob.id)

    assert not notifications.notify(ada.id, "app.update_available", {"version": "2"})
    assert not notifications.notify(ada.id, "workspace.your_role_changed", {"role": "Reviewer"})
    assert notifications.notify(ada.id, "account.password_changed")


def test_rules_authorization_isolation_and_delivery_ceiling(person, db):
    owner, admin, reviewer, outsider = [
        person(name) for name in ("Owner", "Admin", "Reviewer", "Other")
    ]
    workspace = owner.new_workspace("Acme")
    outsider.new_workspace("Other workspace")
    for member in (admin, reviewer):
        assert member.join(owner.join_code(workspace)["code"]).status_code == 200
    row = owner.membership_in(workspace, admin)
    assert owner.members(
        "set-role", workspace, memberId=row["id"], role="security_admin"
    ).is_success
    path = f"/workspaces/{workspace}/notification-rules"
    rule = {"type": CONNECTION_LOST, "enabled": False, "roles": ["owner"]}

    for member in (admin, reviewer, outsider):
        assert member.put(path, json={"rules": [rule]}).status_code == 403
    assert outsider.get(path).status_code == 403
    assert reviewer.get(path).json()["canManage"] is False
    assert owner.get(path).json()["canManage"] is True
    assert owner.put(path, json={"rules": [rule | {"roles": ["reviewer"]}]}).status_code == 422
    assert not db.select(RULES_TABLE, order="event_type", workspace_id=workspace)
    assert owner.put(path, json={"rules": [rule]}).is_success
    assert reviewer.rest.select(RULES_TABLE, order="event_type", workspace_id=workspace)
    assert not outsider.rest.select(RULES_TABLE, order="event_type", workspace_id=workspace)
    assert not owner.rest.update(RULES_TABLE, {"enabled": True}, workspace_id=workspace).is_success
    assert notifications.notify_workspace(workspace, CONNECTION_LOST) == 0

    # A service-role write can bypass the API ceiling. Delivery still enforces it.
    assert db.update(
        RULES_TABLE,
        {"enabled": True, "roles": ["owner", "reviewer"]},
        workspace_id=workspace,
        event_type=CONNECTION_LOST,
    ).is_success
    assert notifications.notify_workspace(workspace, CONNECTION_LOST) == 1
    assert not db.select("notifications", user_id=reviewer.id, type=CONNECTION_LOST)
    assert (
        notifications.notify_workspace(workspace, CONNECTION_LOST, exclude_user_ids={owner.id}) == 0
    )
    assert owner.put(PREFERENCES, json={"app": True, "workspace": False}).is_success
    assert notifications.notify_workspace(workspace, CONNECTION_LOST) == 0


@pytest.mark.parametrize("action", ["revoke", "accept", "decline"])
def test_invitation_notifications(person, db, action):
    owner, invitee = person("Owner"), person("Invitee")
    workspace = owner.new_workspace("Acme")
    invited = owner.members("invite", workspace, email=invitee.email)
    assert invited.is_success, invited.text
    invite_id = invited.json()["member"]["id"]
    personal = db.select("notifications", user_id=invitee.id, type="workspace.invitation_received")
    assert len(personal) == 1
    if action == "revoke":
        assert owner.members("remove", workspace, memberId=invite_id).is_success
        assert not db.select("notifications", user_id=invitee.id, workspace_id=workspace)
    else:
        reply = invitee.members(f"{action}-invite", inviteId=invite_id)
        assert reply.is_success, reply.text
        rows = db.select("notifications", user_id=owner.id, workspace_id=workspace)
        assert [row["type"] for row in rows] == ["workspace.invitation_answered"]


def test_member_producers_use_saved_roles_and_avoid_personal_duplicates(person, db):
    owner, member, observer = [person(name) for name in ("Owner", "Member", "Observer")]
    workspace = owner.new_workspace("Acme")
    path = f"/workspaces/{workspace}/notification-rules"
    rule_type = "workspace.member_role_changed"
    assert owner.put(
        path,
        json={
            "rules": [
                {"type": rule_type, "enabled": True, "roles": ["reviewer", "security_admin"]},
                {"type": "workspace.pr_opened", "enabled": True, "roles": ["reviewer"]},
            ]
        },
    ).is_success

    for user in (member, observer):
        assert user.join(owner.join_code(workspace)["code"]).is_success
    joined = db.select("notifications", user_id=owner.id, type="workspace.member_joined")
    assert len(joined) == 2
    assert (
        notifications.notify_workspace(
            workspace, "workspace.pr_opened", data={"number": 5, "repository": "org/repo"}
        )
        == 2
    )

    row = owner.membership_in(workspace, member)
    for _ in range(2):
        assert owner.members(
            "set-role", workspace, memberId=row["id"], role="security_admin"
        ).is_success
    personal = db.select("notifications", user_id=member.id, type="workspace.your_role_changed")
    assert len(personal) == 1
    group = db.select("notifications", workspace_id=workspace, type=rule_type)
    assert [notice["user_id"] for notice in group] == [observer.id]

    assert owner.members("transfer-ownership", workspace, memberId=row["id"]).is_success
    personal = db.select("notifications", user_id=member.id, type="workspace.your_role_changed")
    assert sorted(notice["title"] for notice in personal) == [
        "Your role is now Owner",
        "Your role is now Security admin",
    ]
    assert observer.members("leave-workspace", workspace).is_success
    assert db.select("notifications", user_id=member.id, type="workspace.member_left")
