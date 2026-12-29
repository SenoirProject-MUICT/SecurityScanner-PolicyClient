"""Integration tests for the 30-day deleted workspace soft-delete, restore, and purge lifecycle."""

import json
import subprocess
import uuid
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.main import app
from policydesk_api.services import workspace_images, workspace_lifecycle
from tests.integration.conftest import API
from tests.integration.test_disconnected_repositories import psql_command
from tests.integration.test_workspace_images import PNG_1PX
from tests.support.keys import app_key  # noqa: F401

TABLE = "public.workspace_audit_log"


def sql(statement: str) -> str:
    result = subprocess.run(
        [*psql_command(), "-qtA"], input=statement, capture_output=True, text=True, timeout=60
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def audit_actions(workspace_id: str) -> list[str]:
    rows = json.loads(
        sql(
            "select coalesce(json_agg(action order by id), '[]') "
            f"from {TABLE} where workspace_id = '{uuid.UUID(workspace_id)}';"
        )
    )
    return rows


def create_api_key(owner, workspace_id: str, name: str = "CI key") -> tuple[str, str]:
    response = owner.post(
        "/api-keys",
        workspace_id,
        json={"name": name, "scopes": ["policies:read"], "expiresInDays": 30},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    return body["id"], body["key"]


def test_soft_delete_revokes_access_and_keeps_data_until_purge(team, person, db, stack):
    owner = team.admin
    member = team.member
    ws = team.workspace

    # Seed policy, join code, API key, email invite, and a notification pointing at this workspace.
    owner.policy(ws)
    join_code = owner.members("create-join-code", ws, expiresInDays=7).json()["joinCode"]
    key_id, key_plaintext = create_api_key(owner, ws)
    sql(
        f"""
        insert into public.workspace_email_invites (workspace_id, email, creator, digest)
        values ('{uuid.UUID(ws)}', 'invitee@example.com', '{uuid.UUID(owner.id)}', repeat('a', 64));
        insert into public.notifications (user_id, workspace_id, category, type, title, link)
        values ('{uuid.UUID(member.id)}', '{uuid.UUID(ws)}', 'workspace', 'workspace.policy_changed',
                'Policy changed', '/{ws}/policies');
        """
    )

    # Confirm type-name mismatch is rejected before soft-delete.
    bad = owner.members("delete-workspace", ws, workspaceName="Wrong name")
    assert bad.status_code == 422
    assert bad.json()["code"] == "confirmation_mismatch"

    # Soft-delete succeeds and returns deadline + bumped revision.
    first = owner.members("delete-workspace", ws)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["success"] is True
    assert body["revision"] == 2
    deleted_at = datetime.fromisoformat(body["deletedAt"].replace("Z", "+00:00"))
    purge_after = datetime.fromisoformat(body["purgeAfter"].replace("Z", "+00:00"))
    assert timedelta(days=29, hours=23) < (purge_after - deleted_at) < timedelta(days=30, hours=1)

    # Repeated delete must NOT extend purge_after or bump revision.
    second = owner.members("delete-workspace", ws)
    assert second.status_code == 200, second.text
    assert second.json()["deletedAt"] == body["deletedAt"]
    assert second.json()["purgeAfter"] == body["purgeAfter"]
    assert second.json()["revision"] == 2

    # Workspace row and policies are kept; API keys, join codes, and invites are revoked/cancelled.
    ws_row = db.select("workspaces", id=ws)[0]
    assert ws_row["lifecycle_state"] == "deleted"
    assert ws_row["deleted_at"] is not None
    assert ws_row["purge_after"] is not None
    assert len(db.select("policies", workspace_id=ws)) == 1
    assert db.select("api_keys", id=key_id)[0]["revoked_at"] is not None
    assert db.select("workspace_join_codes", id=join_code["id"])[0]["revoked_at"] is not None
    invites = db.select("workspace_email_invites", workspace_id=ws)
    assert invites and invites[0]["cancelled_at"] is not None
    assert "workspace.deleted" in audit_actions(ws)

    # Normal lists exclude the deleted workspace.
    listed = owner.members("list-workspaces").json()["workspaces"]
    assert all(item["workspaceId"] != ws for item in listed)
    assert member.members("list-workspaces").json()["workspaces"] == []

    # Normal workspace routes and search deny access while deleted.
    assert owner.get("/policies", ws).status_code in (403, 404)
    assert owner.get(f"/workspaces/{ws}/search", params={"q": "hello"}).status_code in (403, 404)
    assert owner.members("list-members", ws).status_code == 404

    # API key auth rejects the key, and find_api_key hides even an artificially unrevoked key.
    with TestClient(app, base_url="https://testserver") as external:
        api_resp = external.get(
            f"{API}/workspaces/{ws}/policies",
            headers={"Authorization": f"Bearer {key_plaintext}"},
        )
    assert api_resp.status_code == 401
    sql(f"update public.api_keys set revoked_at = null where id = '{uuid.UUID(key_id)}';")
    still_denied = sql(
        f"select count(*) from public.find_api_key((select key_hash from public.api_keys where id = '{uuid.UUID(key_id)}'));"
    )
    assert still_denied == "0"
    sql(f"update public.api_keys set revoked_at = now() where id = '{uuid.UUID(key_id)}';")

    # Search RPC returns empty results for a deleted workspace.
    search_res = json.loads(
        sql(f"select public.search_workspace('{uuid.UUID(ws)}', true, 1, 'policy', 5)::text;")
    )
    assert search_res == {"pull_requests": [], "reviews": []}

    # Notifications pointing at the deleted workspace are hidden from member reads.
    notif_items = member.get("/me/notifications").json()["items"]
    assert all(item.get("workspace_id") != ws for item in notif_items)

    # Owner alone sees the deleted workspace in GET /workspaces/deleted.
    owner_deleted = owner.get("/workspaces/deleted")
    assert owner_deleted.status_code == 200, owner_deleted.text
    assert [item["id"] for item in owner_deleted.json()["items"]] == [ws]
    assert member.get("/workspaces/deleted").json()["items"] == []
    stranger = person("Stranger")
    assert stranger.get("/workspaces/deleted").json()["items"] == []


def test_restore_before_deadline_keeps_revoked_credentials_revoked(team, person, db):
    owner = team.admin
    member = team.member
    ws = team.workspace

    join_code = owner.members("create-join-code", ws, expiresInDays=7).json()["joinCode"]
    key_id, key_plaintext = create_api_key(owner, ws)
    sql(
        f"""
        insert into public.workspace_email_invites (workspace_id, email, creator, digest)
        values ('{uuid.UUID(ws)}', 'invitee@example.com', '{uuid.UUID(owner.id)}', repeat('b', 64));
        insert into public.repository_connections (
            workspace_id, provider, installation_id, account_login, account_type, status
        ) values (
            '{uuid.UUID(ws)}', 'github', 990001, 'acme-org', 'Organization', 'active'
        );
        """
    )

    deleted = owner.members("delete-workspace", ws).json()
    assert member.post(f"/workspaces/{ws}/restore", json={}).status_code == 404
    stranger = person("Stranger")
    assert stranger.post(f"/workspaces/{ws}/restore", json={}).status_code == 404

    # Wrong revision is refused.
    conflict = owner.post(f"/workspaces/{ws}/restore", json={"revision": 99})
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "revision_conflict"

    # Restore before purge_after with optional rename succeeds.
    restored = owner.post(
        f"/workspaces/{ws}/restore",
        json={"revision": deleted["revision"], "name": " Restored Team "},
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["state"] == "active"
    assert restored.json()["name"] == "Restored Team"
    assert restored.json()["revision"] == deleted["revision"] + 1
    assert restored.json()["integrationState"] == "paused"
    assert "workspace.restored" in audit_actions(ws)

    # Retained GitHub connection stays paused and excluded from reconciliation until owner sync.
    from policydesk_api.repositories import repository_integrations

    conns = db.select("repository_connections", workspace_id=ws)
    assert conns and conns[0]["paused_at"] is not None
    active_conns = repository_integrations.list_active_connection_rows(get_admin_client())
    assert all(row["workspace_id"] != ws for row in active_conns)

    # Workspace is visible again.
    listed = owner.members("list-workspaces").json()["workspaces"]
    assert any(item["workspaceId"] == ws and item["name"] == "Restored Team" for item in listed)

    # Previously revoked API keys, join codes, and email invites stay revoked/cancelled.
    assert db.select("api_keys", id=key_id)[0]["revoked_at"] is not None
    assert db.select("workspace_join_codes", id=join_code["id"])[0]["revoked_at"] is not None
    assert db.select("workspace_email_invites", workspace_id=ws)[0]["cancelled_at"] is not None
    with TestClient(app, base_url="https://testserver") as external:
        api_resp = external.get(
            f"{API}/workspaces/{ws}/policies",
            headers={"Authorization": f"Bearer {key_plaintext}"},
        )
    assert api_resp.status_code == 401


def test_restore_after_purge_deadline_is_refused(team, db):
    owner = team.admin
    ws = team.workspace

    owner.members("delete-workspace", ws)
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    sql(
        f"""
        update public.workspaces
        set deleted_at = '{past}'::timestamptz - interval '30 days',
            purge_after = '{past}'::timestamptz
        where id = '{uuid.UUID(ws)}';
        """
    )

    resp = owner.post(f"/workspaces/{ws}/restore", json={})
    assert resp.status_code == 410
    assert resp.json()["code"] == "restore_window_closed"


def test_purge_job_deletes_expired_workspace_files_and_keeps_audit_log(team, db, monkeypatch):
    owner = team.admin
    ws = team.workspace

    bucket = get_admin_client().storage.from_("workspace-banners")
    bucket.upload(f"{ws}/banner.png", PNG_1PX, {"content-type": "image/png"})
    assert bucket.list(ws)

    owner.members("delete-workspace", ws)
    # Move purge_after into the past so the job claims this workspace.
    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    sql(
        f"""
        update public.workspaces
        set deleted_at = '{past}'::timestamptz - interval '30 days',
            purge_after = '{past}'::timestamptz
        where id = '{uuid.UUID(ws)}';
        """
    )

    # First run simulates storage failure after DB row deletion.
    real_remove = workspace_images.remove_all_files_checked

    def fail_once(_admin, _wid):
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(workspace_images, "remove_all_files_checked", fail_once)
    assert workspace_lifecycle.purge_due() >= 1
    assert db.select("workspaces", id=ws) == []
    job_rows = (
        get_admin_client()
        .table("workspace_purge_jobs")
        .select("*")
        .eq("workspace_id", ws)
        .execute()
        .data
    )
    assert len(job_rows) == 1
    assert job_rows[0]["state"] == "db_deleted"

    # Make retry due immediately and succeed.
    sql(
        f"update public.workspace_purge_jobs set next_attempt_at = now() - interval '1 second' where workspace_id = '{uuid.UUID(ws)}';"
    )
    monkeypatch.setattr(workspace_images, "remove_all_files_checked", real_remove)
    assert workspace_lifecycle.purge_due() == 0

    assert bucket.list(ws) == []
    final_rows = (
        get_admin_client()
        .table("workspace_purge_jobs")
        .select("*")
        .eq("workspace_id", ws)
        .execute()
        .data
    )
    assert final_rows[0]["state"] == "completed"
    actions = audit_actions(ws)
    assert actions.count("workspace.deleted") == 1
    assert "workspace.purge_requested" in actions
    assert "workspace.purged" in actions
