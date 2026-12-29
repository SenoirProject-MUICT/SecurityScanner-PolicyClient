"""Integration tests for KAN-159 delete my account lifecycle against real Supabase."""

import json
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.services import account_deletion
from tests.integration.conftest import API, PASSWORD
from tests.integration.test_disconnected_repositories import psql_command
from tests.integration.test_workspace_images import PNG_1PX


def sql(statement: str) -> str:
    result = subprocess.run(
        [*psql_command(), "-qtA"], input=statement, capture_output=True, text=True, timeout=60
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def _create_api_key(owner, workspace_id: str, name: str = "CI key") -> tuple[str, str]:
    resp = owner.post(
        "/api-keys",
        workspace_id,
        json={"name": name, "scopes": ["policies:read"], "expiresInDays": 30},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    return body["id"], body["key"]


def _accept_deletion(person_client, token: str, revision: int, *, idempotency_key: str):
    return person_client.api.post(
        f"{API}/auth/me/account-deletion",
        headers={
            "Authorization": f"Bearer {person_client.token}",
            "Idempotency-Key": idempotency_key,
        },
        json={
            "confirmationToken": token,
            "revision": revision,
            "typedConfirmation": "DELETE",
        },
    )


def _confirm_and_delete(person_client, password: str, *, idempotency_key: str | None = None):
    preview = person_client.get("/auth/me/account-deletion")
    assert preview.status_code == 200, preview.text
    rev = preview.json()["revision"]
    confirm = person_client.post(
        "/auth/me/account-deletion/confirmation",
        json={"currentPassword": password, "revision": rev},
    )
    assert confirm.status_code == 201, confirm.text
    return _accept_deletion(
        person_client,
        confirm.json()["confirmationToken"],
        rev,
        idempotency_key=idempotency_key or str(uuid.uuid4()),
    )


@pytest.mark.platform_row
@pytest.mark.xdist_group("platform_row")
def test_preflight_blocks_active_deleted_and_platform_owners(person, db, stack):
    owner = person("OwnerUser")
    ws_active = owner.new_workspace("ActiveWS")
    ws_deleted = owner.new_workspace("DeletedWS")

    assert owner.members("delete-workspace", ws_deleted).status_code == 200

    # Mark this user as platform owner temporarily and restore cleanly afterwards.
    previous_platform_owner = sql(
        "select coalesce(owner_id::text, '') from public.platform_setup where singleton;"
    )
    sql(f"update public.platform_setup set owner_id = '{uuid.UUID(owner.id)}' where singleton;")
    try:
        resp = owner.get("/auth/me/account-deletion")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["canDelete"] is False
        kinds = {b["kind"] for b in body["blockers"]}
        assert "platform_owner" in kinds
        ws_states = {
            b["workspaceId"]: b["state"] for b in body["blockers"] if b["kind"] == "workspace_owner"
        }
        assert ws_states == {ws_active: "active", ws_deleted: "deleted"}

        # Wrong password refused before blocker check.
        wrong = owner.post(
            "/auth/me/account-deletion/confirmation",
            json={"currentPassword": "NotThePassword!", "revision": body["revision"]},
        )
        assert wrong.status_code == 400
        assert wrong.json()["code"] == "current_password_incorrect"

        # Correct password still refused because of blockers.
        blocked = owner.post(
            "/auth/me/account-deletion/confirmation",
            json={"currentPassword": PASSWORD, "revision": body["revision"]},
        )
        assert blocked.status_code == 409
        assert blocked.json()["code"] == "owner_transfer_required"

        # Raw Auth delete is blocked for platform owner.
        headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
        raw = httpx.delete(
            f"{stack.url}/auth/v1/admin/users/{owner.id}", headers=headers, timeout=20
        )
        assert raw.status_code >= 400
    finally:
        restore = f"'{uuid.UUID(previous_platform_owner)}'" if previous_platform_owner else "null"
        sql(f"update public.platform_setup set owner_id = {restore} where singleton;")

    # Still blocked by workspace owners after removing platform ownership.
    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    raw_ws = httpx.delete(
        f"{stack.url}/auth/v1/admin/users/{owner.id}", headers=headers, timeout=20
    )
    assert raw_ws.status_code >= 400
    assert sql(f"select count(*) from auth.users where id = '{uuid.UUID(owner.id)}';") == "1"


def test_full_account_deletion_revokes_scrubs_preserves_audit_and_allows_fresh_signup(
    person, db, stack
):
    owner = person("TeamOwner")
    ws = owner.new_workspace("SharedTeam")
    ws_trash = owner.new_workspace("TrashTeam")
    member_email = f"delete-me-{uuid.uuid4().hex[:10]}@example.com"
    member = person("DeletingMember", email=member_email)

    # Join both workspaces as security_admin (not owner).
    code_active = owner.join_code(ws)["code"]
    assert member.join(code_active).status_code == 200
    code_trash = owner.join_code(ws_trash)["code"]
    assert member.join(code_trash).status_code == 200

    member_row = owner.membership_in(ws, member)
    assert (
        owner.members("set-role", ws, memberId=member_row["id"], role="security_admin").status_code
        == 200
    )
    trash_member_row = owner.membership_in(ws_trash, member)
    assert (
        owner.members(
            "set-role", ws_trash, memberId=trash_member_row["id"], role="security_admin"
        ).status_code
        == 200
    )

    # Create API keys in BOTH active and soon-to-be-deleted workspaces, plus avatar & GitHub link.
    active_key_id, active_key_secret = _create_api_key(member, ws, "Active WS Key")
    trash_key_id, _ = _create_api_key(member, ws_trash, "Trash WS Key")
    assert owner.members("delete-workspace", ws_trash).status_code == 200
    assert (
        member.post("/me/avatar", files={"file": ("avatar.png", PNG_1PX, "image/png")}).status_code
        == 200
    )
    # Seed a policy version, a policy label, an announcement, a join code authored by member,
    # a pending invite issued by member (simulating a former owner who transferred ownership),
    # GitHub link, and personal notification.
    created_policy = member.policy(ws)
    invite_digest = uuid.uuid4().hex + uuid.uuid4().hex
    member_join = owner.join_code(ws, days=7)
    member_join_code = member_join["code"]
    sql(
        f"""
        update public.workspace_join_codes
        set created_by = '{uuid.UUID(member.id)}'
        where id = '{uuid.UUID(member_join["id"])}';
        insert into public.policy_labels (workspace_id, owner_id, name, created_by)
        values ('{uuid.UUID(ws)}', '{uuid.UUID(member.id)}', 'MemberLabel', 'DeletingMember');
        insert into public.workspace_email_invites (workspace_id, email, creator, digest)
        values ('{uuid.UUID(ws)}', 'former-invitee@example.com', '{uuid.UUID(member.id)}', '{invite_digest}');
        insert into public.announcements (
          workspace_id, level, headline, details, starts_at, ends_at, version, created_by, created_by_name
        )
        values (
          '{uuid.UUID(ws)}', 'normal', 'Team update', 'Details',
          now() - interval '1 hour', now() + interval '1 day', 1,
          '{uuid.UUID(member.id)}', 'DeletingMember'
        );
        insert into public.github_user_links (user_id, github_user_id, github_login, access_token)
        values ('{uuid.UUID(member.id)}', 999999, 'delete-me-gh', 'enc-token');
        insert into public.notifications (user_id, workspace_id, category, type, title, link)
        values ('{uuid.UUID(member.id)}', '{uuid.UUID(ws)}', 'account', 'account.test', 'Hi', '/');
        """
    )

    audit_before = sql(
        f"select count(*) from public.workspace_audit_log where workspace_id = '{uuid.UUID(ws)}';"
    )

    # Preview shows 1 affected active key (soft-deleting ws_trash already revoked trash_key_id).
    preview = member.get("/auth/me/account-deletion").json()
    assert preview["canDelete"] is True
    assert preview["affectedKeyCount"] == 1
    assert preview["affectedWorkspaceCount"] == 2

    # Execute deletion.
    accepted = _confirm_and_delete(member, PASSWORD)
    assert accepted.status_code == 202, accepted.text
    status_token = accepted.json()["statusToken"]

    # Receipt endpoint reports deleted (no auth required).
    anon_status = member.api.post(
        f"{API}/auth/account-deletion-status",
        json={"statusToken": status_token},
    )
    assert anon_status.status_code == 200
    assert anon_status.json()["state"] == "deleted"

    # Old bearer token is immediately dead.
    assert member.get("/auth/me").status_code == 401

    # Both API keys are revoked and have created_by nulled.
    key_rows = json.loads(
        sql(
            "select json_agg(json_build_object('id', id, 'revoked', revoked_at is not null, "
            "'created_by', created_by)) from public.api_keys "
            f"where id in ('{uuid.UUID(active_key_id)}', '{uuid.UUID(trash_key_id)}');"
        )
    )
    assert len(key_rows) == 2
    assert all(r["revoked"] is True and r["created_by"] is None for r in key_rows)

    # External API rejects the revoked key immediately.
    with TestClient(app, base_url="https://testserver") as external:
        ext = external.get(
            f"{API}/workspaces/{ws}/policies",
            headers={"Authorization": f"Bearer {active_key_secret}"},
        )
    assert ext.status_code == 401

    # Personal records, GitHub link, memberships, and Auth user are gone.
    assert sql(f"select count(*) from auth.users where id = '{uuid.UUID(member.id)}';") == "0"
    assert (
        sql(
            f"select count(*) from public.workspace_memberships where user_id = '{uuid.UUID(member.id)}';"
        )
        == "0"
    )
    assert (
        sql(
            f"select count(*) from public.github_user_links where user_id = '{uuid.UUID(member.id)}';"
        )
        == "0"
    )
    assert (
        sql(f"select count(*) from public.notifications where user_id = '{uuid.UUID(member.id)}';")
        == "0"
    )

    # Join code issued by deleted member was revoked and creator link cleared.
    bystander = person("JoinAttempt")
    assert bystander.join(member_join_code).status_code in (400, 404, 410)
    assert (
        sql(
            "select count(*) from public.workspace_join_codes "
            f"where id = '{uuid.UUID(member_join['id'])}' "
            "and revoked_at is not null and created_by is null;"
        )
        == "1"
    )

    # Owner received an in-app notification about revoked API keys without key material.
    owner_notices = sql(
        "select coalesce(json_agg(title), '[]') from public.notifications "
        f"where user_id = '{uuid.UUID(owner.id)}' and type = 'workspace.api_key_revoked_account_deleted';"
    )
    assert json.loads(owner_notices)

    # Policy, label, announcement, and policy version attribution were scrubbed to Deleted account.
    assert (
        sql(
            f"select created_by from public.policies where id = '{uuid.UUID(created_policy['id'])}';"
        )
        == "Deleted account"
    )
    assert (
        sql(
            f"select created_by from public.policy_labels where workspace_id = '{uuid.UUID(ws)}' "
            "and name = 'MemberLabel';"
        )
        == "Deleted account"
    )
    assert (
        sql(
            f"select created_by_name from public.announcements where workspace_id = '{uuid.UUID(ws)}' "
            "and headline = 'Team update';"
        )
        == "Deleted account"
    )
    assert (
        sql(
            f"select count(*) from public.workspace_email_invites where digest = '{invite_digest}' "
            "and cancelled_at is not null and creator is null;"
        )
        == "1"
    )
    scrubbed_names = json.loads(
        sql(
            "select coalesce(json_agg(created_by_name), '[]') from public.policy_versions "
            f"where workspace_id = '{uuid.UUID(ws)}';"
        )
    )
    assert "Deleted account" in scrubbed_names
    assert "DeletingMember" not in scrubbed_names

    # Workspace audit log kept all previous rows intact and platform audit logged account.deleted.
    audit_after = sql(
        f"select count(*) from public.workspace_audit_log where workspace_id = '{uuid.UUID(ws)}';"
    )
    assert int(audit_after) >= int(audit_before)
    assert (
        sql(
            "select count(*) from public.platform_audit_log "
            "where area = 'accounts' and action = 'account.deleted';"
        )
        != "0"
    )

    # Re-registering the same email gets a brand-new UUID with no prior memberships.
    reborn = person("NewMember", email=member_email)
    assert reborn.id != member.id
    assert reborn.members("list-workspaces").json()["workspaces"] == []
    assert account_deletion.purge_due() == 0


def test_concurrent_ownership_transfer_and_deletion_never_orphans_workspace(person, db):
    owner = person("RaceOwner")
    ws = owner.new_workspace("RaceWS")
    admin = person("RaceAdmin")
    assert admin.join(owner.join_code(ws)["code"]).status_code == 200
    admin_member = owner.membership_in(ws, admin)
    assert (
        owner.members(
            "set-role", ws, memberId=admin_member["id"], role="security_admin"
        ).status_code
        == 200
    )

    preview = admin.get("/auth/me/account-deletion").json()
    confirm = admin.post(
        "/auth/me/account-deletion/confirmation",
        json={"currentPassword": PASSWORD, "revision": preview["revision"]},
    )
    assert confirm.status_code == 201
    token = confirm.json()["confirmationToken"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        transfer_fut = pool.submit(
            owner.members, "transfer-ownership", ws, memberId=admin_member["id"]
        )
        delete_fut = pool.submit(
            _accept_deletion,
            admin,
            token,
            preview["revision"],
            idempotency_key=str(uuid.uuid4()),
        )
        transfer_resp = transfer_fut.result()
        delete_resp = delete_fut.result()

    # Exactly one outcome wins; workspace always has exactly one active owner.
    active_owners = int(
        sql(
            "select count(*) from public.workspace_memberships "
            f"where workspace_id = '{uuid.UUID(ws)}' and role = 'owner' and status = 'active';"
        )
    )
    assert active_owners == 1
    assert not (transfer_resp.status_code == 200 and delete_resp.status_code == 202)
