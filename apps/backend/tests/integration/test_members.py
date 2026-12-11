"""Members, invitations and join codes."""

import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from policydesk_api.services import workspace_members


def test_a_join_code_makes_a_member(person, db):
    admin, joiner = person("Admin"), person("Joiner")
    workspace = admin.new_workspace()
    code = admin.join_code(workspace)

    assert joiner.join(code["code"].lower()).json() == {"success": True, "workspaceId": workspace}

    listed = joiner.members("list-workspaces").json()["workspaces"]
    assert listed == [
        {"workspaceId": workspace, "name": "Team", "role": "member", "isDefault": True}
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


def test_the_last_admin_stays(team):
    me = team.admin.membership_in(team.workspace, team.admin)["id"]

    assert (
        team.admin.members("set-role", team.workspace, memberId=me, role="member").status_code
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


def test_concurrent_admin_demotions_keep_at_least_one_admin(person, db):
    for _ in range(6):
        admin_a, admin_b = person("AdminA"), person("AdminB")
        workspace = admin_a.new_workspace()
        assert admin_b.join(admin_a.join_code(workspace)["code"]).status_code == 200
        mb = admin_a.membership_in(workspace, admin_b)["id"]
        ma = admin_a.membership_in(workspace, admin_a)["id"]
        assert admin_a.members("set-role", workspace, memberId=mb, role="admin").status_code == 200

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(admin_a.members, "set-role", workspace, memberId=mb, role="member")
            second = pool.submit(admin_b.members, "set-role", workspace, memberId=ma, role="member")
            statuses = sorted([first.result().status_code, second.result().status_code])

        active_admins = [
            row
            for row in db.select("workspace_memberships", workspace_id=workspace)
            if row["role"] == "admin" and row["status"] == "active"
        ]
        assert statuses[0] == 200 and statuses[1] in (403, 409)
        assert len(active_admins) == 1


def test_concurrent_admin_disable_and_remove_keep_at_least_one_admin(person, db):
    for _ in range(4):
        admin_a, admin_b = person("AdminA"), person("AdminB")
        workspace = admin_a.new_workspace()
        assert admin_b.join(admin_a.join_code(workspace)["code"]).status_code == 200
        mb = admin_a.membership_in(workspace, admin_b)["id"]
        ma = admin_a.membership_in(workspace, admin_a)["id"]
        assert admin_a.members("set-role", workspace, memberId=mb, role="admin").status_code == 200

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(
                admin_a.members, "set-status", workspace, memberId=mb, status="disabled"
            )
            second = pool.submit(admin_b.members, "remove", workspace, memberId=ma)
            statuses = sorted([first.result().status_code, second.result().status_code])

        active_admins = [
            row
            for row in db.select("workspace_memberships", workspace_id=workspace)
            if row["role"] == "admin" and row["status"] == "active"
        ]
        assert statuses[0] == 200 and statuses[1] in (403, 409)
        assert len(active_admins) == 1


def test_removing_a_member_ends_their_access(team):
    membership = team.admin.membership_in(team.workspace, team.member)

    assert (
        team.admin.members("remove", team.workspace, memberId=membership["id"]).status_code == 200
    )

    assert team.member.members("list-members", team.workspace).status_code == 403
    assert team.member.get("/policies", team.workspace).json() == []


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


def test_inviting_an_existing_user_adds_them_at_once(team, person):
    friend = person("Friend")

    response = team.admin.members(
        "invite", team.workspace, email=friend.email.upper(), role="member"
    )

    assert (response.json()["member"]["status"], response.json()["member"]["user_id"]) == (
        "active",
        friend.id,
    )
    assert (
        team.admin.members("invite", team.workspace, email=friend.email, role="member").status_code
        == 409
    )


@pytest.fixture
def mail(monkeypatch, stack):
    """No mail server runs, so sending an invitation just creates the account it would have created."""
    sent = []

    def send(email: str) -> str:
        sent.append(email)
        headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
        created = httpx.post(
            f"{stack.url}/auth/v1/admin/users", headers=headers, json={"email": email}, timeout=20
        )
        created.raise_for_status()
        return created.json()["id"]

    monkeypatch.setattr(workspace_members, "_send_invite", send)
    return sent


def invited_row(team, db, mail, email: str) -> dict:
    response = team.admin.members("invite", team.workspace, email=email, role="admin")
    assert response.status_code == 200, response.text
    assert mail == [email]
    return db.select("workspace_memberships", workspace_id=team.workspace, email=email)[0]


def test_an_invitation_waits_until_the_person_signs_in(team, db, mail, stack):
    email = f"new-{uuid.uuid4().hex[:10]}@example.com"
    row = invited_row(team, db, mail, email)
    assert (row["status"], row["role"]) == ("invited", "admin")

    # They accept: set a password on the invited account and sign in.
    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    httpx.put(
        f"{stack.url}/auth/v1/admin/users/{row['user_id']}",
        headers=headers,
        json={"password": "integration-test-password", "email_confirm": True},
        timeout=20,
    ).raise_for_status()
    token = team.admin.api.post(
        "/api/v1/auth/sign-in", json={"email": email, "password": "integration-test-password"}
    ).json()["session"]["accessToken"]
    listed = team.admin.api.post(
        "/api/v1/workspace-members",
        json={"action": "list-workspaces"},
        headers={"Authorization": f"Bearer {token}"},
    ).json()

    assert [(item["workspaceId"], item["role"]) for item in listed["workspaces"]] == [
        (team.workspace, "admin")
    ]


@pytest.mark.parametrize("other_local", ["jane_doe", "%"])
def test_an_invitation_is_only_for_the_exact_address(team, person, db, mail, other_local):
    suffix = uuid.uuid4().hex[:10]
    row = invited_row(team, db, mail, f"jane.doe-{suffix}@example.com")
    other = person("Other", email=f"{other_local}-{suffix}@example.com")

    listed = other.members("list-workspaces").json()["workspaces"]

    assert listed == []
    assert db.select("workspace_memberships", id=row["id"])[0]["user_id"] == row["user_id"]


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
