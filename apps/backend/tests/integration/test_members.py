"""Members, invitations and join codes."""

import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest


def test_a_join_code_makes_a_reviewer(person, db):
    admin, joiner = person("Admin"), person("Joiner")
    workspace = admin.new_workspace()
    code = admin.join_code(workspace)

    assert joiner.join(code["code"].lower()).json() == {"success": True, "workspaceId": workspace}

    listed = joiner.members("list-workspaces").json()["workspaces"]
    membership = db.select("workspace_memberships", workspace_id=workspace, user_id=joiner.id)[0]
    assert listed == [
        {
            "workspaceId": workspace,
            "name": "Team",
            "bannerUrl": None,
            "bannerIconUrl": None,
            "bannerPlaceholder": None,
            "role": "reviewer",
            "isDefault": True,
            "canLeave": True,
            "memberCount": 2,
            "policyCount": 0,
            "lastActivityAt": membership["created_at"],
        }
    ]
    assert joiner.join(code["code"]).status_code == 409
    # Only a hash and an encrypted copy are stored.
    stored = db.select("workspace_join_codes", id=code["id"])[0]
    assert code["code"] not in str(stored)


def test_an_admin_can_reveal_and_revoke_a_code(team, person):
    code = team.admin.join_code(team.workspace, days=7)
    listed = team.admin.members("list-join-codes", team.workspace).json()["joinCodes"]
    assert {row["id"] for row in listed} >= {code["id"]}
    assert all(
        row["code_available"] and "code" not in row and "code_hash" not in row for row in listed
    )

    assert team.admin.members("reveal-join-code", team.workspace, codeId=code["id"]).json() == {
        "code": code["code"]
    }
    assert (
        team.admin.members("revoke-join-code", team.workspace, codeId=code["id"]).status_code == 200
    )
    assert (
        team.admin.members("revoke-join-code", team.workspace, codeId=code["id"]).status_code == 404
    )
    assert person("Late").join(code["code"]).status_code == 404


def test_an_expired_code_is_refused(team, person, db):
    code = team.admin.join_code(team.workspace)
    db.update(
        "workspace_join_codes",
        {"created_at": "2020-01-01T00:00:00Z", "expires_at": "2020-01-02T00:00:00Z"},
        id=code["id"],
    )

    assert person("Late").join(code["code"]).status_code == 404


@pytest.mark.parametrize(("days", "status"), [(0, 422), (2, 422), (365, 422), (30, 200)])
def test_codes_last_1_7_or_30_days(team, days, status):
    assert (
        team.admin.members("create-join-code", team.workspace, expiresInDays=days).status_code
        == status
    )


def test_a_code_from_another_workspace_cannot_be_revealed_or_revoked(team, person):
    outsider = person("Outsider")
    own = outsider.new_workspace()
    code = team.admin.join_code(team.workspace)

    assert outsider.members("reveal-join-code", own, codeId=code["id"]).status_code == 404
    assert outsider.members("revoke-join-code", own, codeId=code["id"]).status_code == 404


def test_a_disabled_member_cannot_rejoin_with_a_code(team):
    membership = team.admin.membership_in(team.workspace, team.member)
    team.admin.members("set-status", team.workspace, memberId=membership["id"], status="disabled")

    assert team.member.join(team.admin.join_code(team.workspace)["code"]).status_code == 403
    assert team.member.members("list-workspaces").json()["workspaces"] == []

    team.admin.members("set-status", team.workspace, memberId=membership["id"], status="active")
    assert team.member.get("/workspace-settings", team.workspace).status_code == 200


def test_reactivating_a_disabled_member_with_another_default_workspace(team, db):
    membership = team.admin.membership_in(team.workspace, team.member)
    assert (
        team.admin.members(
            "set-status", team.workspace, memberId=membership["id"], status="disabled"
        ).status_code
        == 200
    )
    own_workspace = team.member.new_workspace("Own")

    reactivated = team.admin.members(
        "set-status", team.workspace, memberId=membership["id"], status="active"
    )
    assert reactivated.status_code == 200, reactivated.text

    workspaces = team.member.members("list-workspaces").json()["workspaces"]
    by_id = {row["workspaceId"]: row for row in workspaces}
    assert set(by_id) == {team.workspace, own_workspace}
    assert by_id[own_workspace]["isDefault"] is True
    assert by_id[team.workspace]["isDefault"] is False


def test_the_owner_stays_until_ownership_is_transferred(team):
    me = team.admin.membership_in(team.workspace, team.admin)["id"]

    assert (
        team.admin.members(
            "set-role", team.workspace, memberId=me, role="security_admin"
        ).status_code
        == 409
    )
    assert (
        team.admin.members("set-status", team.workspace, memberId=me, status="disabled").status_code
        == 409
    )
    assert team.admin.members("remove", team.workspace, memberId=me).status_code == 409


def test_deleting_the_sole_admins_auth_user_is_allowed(person, db, stack):
    sole_admin = person("SoleAdmin")
    workspace = sole_admin.new_workspace("Solo")

    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    deleted = httpx.delete(
        f"{stack.url}/auth/v1/admin/users/{sole_admin.id}", headers=headers, timeout=20
    )

    assert deleted.status_code == 200, deleted.text
    assert db.select("workspace_memberships", workspace_id=workspace) == []


def test_concurrent_attempts_on_the_owner_are_all_refused(person, db):
    owner = person("Owner")
    workspace = owner.new_workspace()
    joiner = person("Joiner")
    assert joiner.join(owner.join_code(workspace)["code"]).status_code == 200
    me = owner.membership_in(workspace, owner)["id"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(
            owner.members, "set-role", workspace, memberId=me, role="security_admin"
        )
        second = pool.submit(owner.members, "set-status", workspace, memberId=me, status="disabled")
        statuses = sorted([first.result().status_code, second.result().status_code])

    assert statuses == [409, 409]
    row = db.select("workspace_memberships", id=me)[0]
    assert (row["role"], row["status"]) == ("owner", "active")


def test_every_security_admin_can_be_demoted_and_the_owner_remains(person, db):
    owner = person("Owner")
    workspace = owner.new_workspace()
    ids = []
    for name in ("First", "Second"):
        joiner = person(name)
        assert joiner.join(owner.join_code(workspace)["code"]).status_code == 200
        ids.append(owner.membership_in(workspace, joiner)["id"])
        assert (
            owner.members(
                "set-role", workspace, memberId=ids[-1], role="security_admin"
            ).status_code
            == 200
        )

    for member_id in ids:
        assert (
            owner.members("set-role", workspace, memberId=member_id, role="reviewer").status_code
            == 200
        )

    rows = db.select("workspace_memberships", workspace_id=workspace)
    active_owners = [row for row in rows if row["role"] == "owner" and row["status"] == "active"]
    assert len(active_owners) == 1
    assert active_owners[0]["user_id"] == owner.id
    assert all(row["role"] == "reviewer" for row in rows if row["user_id"] != owner.id)


def test_removing_a_member_ends_their_access(team):
    membership = team.admin.membership_in(team.workspace, team.member)

    assert (
        team.admin.members("remove", team.workspace, memberId=membership["id"]).status_code == 200
    )

    assert team.member.members("list-members", team.workspace).status_code == 403
    assert team.member.get("/policies", team.workspace).status_code == 403


def test_renaming_and_deleting_the_workspace(team, db):
    team.admin.policy(team.workspace)

    assert (
        team.admin.members("update-workspace", team.workspace, name=" Renamed ").json()[
            "workspace"
        ]["name"]
        == "Renamed"
    )
    assert team.admin.members("delete-workspace", team.workspace).json() == {"success": True}

    for table in ("workspace_memberships", "policies", "workspace_join_codes"):
        assert db.select(table, workspace_id=team.workspace) == []


def test_an_invite_waits_for_the_invited_person_to_accept_it(team, person, db):
    friend = person("Friend")
    team.admin.policy(team.workspace)

    response = team.admin.members(
        "invite", team.workspace, email=friend.email.upper(), role="admin"
    )

    member = response.json()["member"]
    # The role an owner asks for is never honoured: invited people join as reviewers.
    assert (member["status"], member["role"], member["user_id"]) == (
        "invited",
        "reviewer",
        friend.id,
    )
    assert db.select("workspace_memberships", id=member["id"])[0]["invited_by"] == team.admin.id
    # A pending invitation grants no access through the API or RLS.
    assert friend.members("list-workspaces").json()["workspaces"] == []
    assert friend.get("/policies", team.workspace).status_code == 403
    assert friend.members("list-members", team.workspace).status_code == 403
    assert friend.rest.select("policies", workspace_id=team.workspace) == []
    # A second invitation while one is pending is a conflict.
    assert team.admin.members("invite", team.workspace, email=friend.email).status_code == 409
    # The invited person still shows in the member list, as an invitation to cancel.
    listed = team.admin.members("list-members", team.workspace).json()["members"]
    assert next(row for row in listed if row["user_id"] == friend.id)["status"] == "invited"


def test_the_invited_person_lists_and_accepts_their_invitation(team, person, db):
    friend = person("Friend")
    team.admin.members("invite", team.workspace, email=friend.email)

    listed = friend.members("list-invites").json()["invites"]
    assert [(row["workspaceId"], row["workspaceName"], row["invitedBy"]) for row in listed] == [
        (team.workspace, "Team", team.admin.name)
    ]
    assert listed[0]["invitedAt"]

    accepted = friend.members("accept-invite", inviteId=listed[0]["inviteId"])

    assert accepted.json() == {"success": True, "workspaceId": team.workspace}
    assert friend.members("list-invites").json()["invites"] == []
    membership = db.select("workspace_memberships", workspace_id=team.workspace, user_id=friend.id)[
        0
    ]
    assert friend.members("list-workspaces").json()["workspaces"] == [
        {
            "workspaceId": team.workspace,
            "name": "Team",
            "bannerUrl": None,
            "bannerIconUrl": None,
            "bannerPlaceholder": None,
            "role": "reviewer",
            "isDefault": True,
            "canLeave": True,
            "memberCount": 3,
            "policyCount": 0,
            "lastActivityAt": membership["created_at"],
        }
    ]
    assert friend.get("/policies", team.workspace).status_code == 200


def test_accepting_keeps_an_existing_default_workspace(team, person):
    friend = person("Friend")
    own = friend.new_workspace("Own")
    team.admin.members("invite", team.workspace, email=friend.email)
    invite = friend.members("list-invites").json()["invites"][0]

    accepted = friend.members("accept-invite", inviteId=invite["inviteId"])

    assert accepted.status_code == 200
    by_id = {
        row["workspaceId"]: row for row in friend.members("list-workspaces").json()["workspaces"]
    }
    assert by_id[own]["isDefault"] is True
    assert by_id[team.workspace]["isDefault"] is False


def test_accepting_twice_conflicts_once(team, person, db):
    friend = person("Friend")
    team.admin.members("invite", team.workspace, email=friend.email)
    invite = friend.members("list-invites").json()["invites"][0]["inviteId"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(friend.members, "accept-invite", inviteId=invite)
        second = pool.submit(friend.members, "accept-invite", inviteId=invite)
        statuses = sorted([first.result().status_code, second.result().status_code])

    assert statuses == [200, 409]
    rows = db.select("workspace_memberships", workspace_id=team.workspace, user_id=friend.id)
    assert [(row["status"], row["role"]) for row in rows] == [("active", "reviewer")]


def test_only_the_invited_account_can_see_or_accept_the_invitation(team, person):
    friend, stranger = person("Friend"), person("Stranger")
    team.admin.members("invite", team.workspace, email=friend.email)
    invite = friend.members("list-invites").json()["invites"][0]["inviteId"]

    assert stranger.members("list-invites").json()["invites"] == []
    assert stranger.members("accept-invite", inviteId=invite).status_code == 404
    assert stranger.members("decline-invite", inviteId=invite).status_code == 404
    assert len(friend.members("list-invites").json()["invites"]) == 1


def test_an_admin_can_cancel_an_invitation_and_send_it_again(team, person, db):
    friend = person("Friend")
    team.admin.members("invite", team.workspace, email=friend.email)
    invite = friend.members("list-invites").json()["invites"][0]["inviteId"]

    cancelled = team.admin.members(
        "remove", team.workspace, memberId=team.admin.membership_in(team.workspace, friend)["id"]
    )
    assert cancelled.status_code == 200
    assert friend.members("accept-invite", inviteId=invite).status_code == 404
    assert friend.members("list-invites").json()["invites"] == []

    # A cancelled invitation can be sent again, and then accepted.
    assert team.admin.members("invite", team.workspace, email=friend.email).status_code == 200
    fresh = friend.members("list-invites").json()["invites"][0]["inviteId"]
    assert friend.members("accept-invite", inviteId=fresh).status_code == 200
    assert friend.get("/policies", team.workspace).status_code == 200


def test_declining_removes_the_invitation_and_it_can_be_sent_again(team, person, db):
    friend = person("Friend")
    team.admin.members("invite", team.workspace, email=friend.email)
    invite = friend.members("list-invites").json()["invites"][0]

    assert friend.members("decline-invite", inviteId=invite["inviteId"]).json() == {"success": True}
    assert friend.members("list-invites").json()["invites"] == []
    assert db.select("workspace_memberships", workspace_id=team.workspace, user_id=friend.id) == []

    assert team.admin.members("invite", team.workspace, email=friend.email).status_code == 200
    again = friend.members("list-invites").json()["invites"][0]["inviteId"]
    assert friend.members("accept-invite", inviteId=again).status_code == 200


def test_joining_with_a_code_activates_a_pending_invitation(team, person):
    friend = person("Friend")
    team.admin.members("invite", team.workspace, email=friend.email, role="admin")
    invite = friend.members("list-invites").json()["invites"][0]["inviteId"]

    assert friend.join(team.admin.join_code(team.workspace)["code"]).status_code == 200

    workspaces = friend.members("list-workspaces").json()["workspaces"]
    assert [(row["workspaceId"], row["role"]) for row in workspaces] == [
        (team.workspace, "reviewer")
    ]
    assert friend.members("accept-invite", inviteId=invite).status_code == 409


def test_an_admin_cannot_grant_access_to_a_pending_invitation_directly(team, person):
    friend = person("Friend")
    team.admin.members("invite", team.workspace, email=friend.email)
    membership = team.admin.membership_in(team.workspace, friend)

    assert (
        team.admin.members(
            "set-status", team.workspace, memberId=membership["id"], status="active"
        ).status_code
        == 409
    )
    assert (
        team.admin.members(
            "set-role", team.workspace, memberId=membership["id"], role="admin"
        ).status_code
        == 409
    )
    assert friend.members("list-workspaces").json()["workspaces"] == []


def test_inviting_an_unregistered_email_is_refused_without_creating_an_account(
    team, db, stack, api
):
    email = f"new-{uuid.uuid4().hex[:10]}@example.com"

    response = team.admin.members("invite", team.workspace, email=email, role="member")

    assert response.status_code == 404
    assert "join code" in response.json()["detail"].lower()
    assert db.select("workspace_memberships", workspace_id=team.workspace, email=email) == []

    # No passwordless Auth account was pre-created, so the person can still sign up normally.
    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    users = httpx.get(
        f"{stack.url}/auth/v1/admin/users", params={"per_page": 1000}, headers=headers, timeout=20
    ).json()["users"]
    assert all((user.get("email") or "").lower() != email for user in users)

    signed_up = api.post(
        "/api/v1/auth/sign-up",
        json={"email": email, "password": "integration-test-password", "name": "New Teammate"},
    )
    assert signed_up.status_code == 200, signed_up.text


def test_a_legacy_invited_row_is_not_auto_claimed_on_sign_up(team, person, db):
    email = f"legacy-{uuid.uuid4().hex[:10]}@example.com"
    inserted = db.insert(
        "workspace_memberships",
        {
            "workspace_id": team.workspace,
            "user_id": None,
            "email": email,
            "display_name": "Legacy",
            "role": "security_admin",
            "status": "invited",
            "is_default": False,
        },
    )
    assert inserted.is_success, inserted.text
    row_id = inserted.json()[0]["id"]

    newcomer = person("Newcomer", email=email)
    assert newcomer.members("list-workspaces").json()["workspaces"] == []
    assert db.select("workspace_memberships", id=row_id)[0]["status"] == "invited"

    # Joining with an owner-shared join code activates them as a reviewer, not security admin.
    assert newcomer.join(team.admin.join_code(team.workspace)["code"]).status_code == 200
    updated = db.select("workspace_memberships", id=row_id)[0]
    assert (updated["status"], updated["role"], updated["user_id"]) == (
        "active",
        "reviewer",
        newcomer.id,
    )


@pytest.mark.parametrize("other_local", ["jane_doe", "%"])
def test_an_active_membership_is_only_reattached_to_the_exact_address(person, db, other_local):
    suffix = uuid.uuid4().hex[:10]
    owner = person("Owner", email=f"jane.doe-{suffix}@example.com")
    workspace = owner.new_workspace()
    other = person("Other", email=f"{other_local}-{suffix}@example.com")

    assert other.members("list-workspaces").json()["workspaces"] == []
    assert db.select("workspace_memberships", workspace_id=workspace)[0]["user_id"] == owner.id


def test_membership_email_matching_is_case_insensitive(person, db):
    suffix = uuid.uuid4().hex[:10]
    lower_email = f"mixed.case-{suffix}@example.com"
    owner = person("Owner", email=lower_email)
    workspace = owner.new_workspace()
    row = db.select("workspace_memberships", workspace_id=workspace)[0]
    assert row["email"] == lower_email

    # Even if a row is written with mixed case, the trigger normalizes it so exact lookup matches.
    db.update("workspace_memberships", {"email": lower_email.upper()}, id=row["id"])
    assert db.select("workspace_memberships", id=row["id"])[0]["email"] == lower_email
    assert owner.members("list-workspaces").json()["workspaces"][0]["workspaceId"] == workspace


def test_the_owner_cannot_leave_but_a_security_admin_and_a_reviewer_can(person, db):
    owner = person("Owner")
    workspace = owner.new_workspace()
    admin, reviewer = person("Admin"), person("Reviewer")
    for joiner in (admin, reviewer):
        assert joiner.join(owner.join_code(workspace)["code"]).status_code == 200
    admin_id = owner.membership_in(workspace, admin)["id"]
    assert (
        owner.members("set-role", workspace, memberId=admin_id, role="security_admin").status_code
        == 200
    )

    refused = owner.members("leave-workspace", workspace)
    assert refused.status_code == 409
    assert "Transfer ownership" in refused.json()["detail"]
    for leaver in (admin, reviewer):
        assert leaver.members("leave-workspace", workspace).status_code == 200
        assert leaver.members("list-members", workspace).status_code == 403

    rows = db.select("workspace_memberships", workspace_id=workspace)
    assert [row["user_id"] for row in rows] == [owner.id]


def test_the_workspace_list_carries_counts_and_who_can_leave(team):
    [mine] = [w for w in team.admin.members("list-workspaces").json()["workspaces"]]
    assert mine["canLeave"] is False
    assert mine["memberCount"] >= 2
    assert mine["policyCount"] == 0
    assert mine["lastActivityAt"]
    [theirs] = [w for w in team.member.members("list-workspaces").json()["workspaces"]]
    assert theirs["canLeave"] is True
