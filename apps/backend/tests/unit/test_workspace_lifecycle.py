"""Unit tests for the 30-day deleted workspace soft-delete, restore, and purge lifecycle."""

import base64
import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.errors import CodedError
from policydesk_api.main import app
from policydesk_api.schemas.workspace import RestoreWorkspaceInput, WorkspaceAction
from policydesk_api.services import (
    github_webhooks,
    scan_import,
    workspace_images,
    workspace_lifecycle,
    workspace_members,
)
from tests.unit.conftest import make_user
from tests.unit.test_picture_backfill import BANNERS, FakeStorage

WS_1 = "11111111-1111-4111-8111-111111111111"
WS_2 = "22222222-2222-4222-8222-222222222222"
USER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
USER_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"


class _Exec:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, handler):
        self._handler = handler
        self._filters: dict[str, object] = {}
        self._op = "select"
        self._values = None
        self._is_null: set[str] = set()
        self._in_values: dict[str, list] = {}

    def select(self, *_args, **_kwargs):
        return self

    def update(self, values):
        self._op = "update"
        self._values = values
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, key, value):
        self._filters[key] = value
        return self

    def is_(self, key, value):
        if value == "null":
            self._is_null.add(key)
        return self

    def in_(self, key, values):
        self._in_values[key] = list(values)
        return self

    def order(self, *_args, **_kwargs):
        return self

    def limit(self, *_args):
        return self

    def maybe_single(self):
        return self

    def execute(self):
        return _Exec(self._handler(self))


def _client_with_rpc(rpc_handler, table_handler=None, storage=None):
    return SimpleNamespace(
        rpc=lambda name, params=None: _Query(lambda _q: rpc_handler(name, params or {})),
        table=lambda name: _Query(lambda q: table_handler(name, q) if table_handler else []),
        storage=storage,
    )


def test_soft_delete_uses_rpc_and_keeps_banner_files(monkeypatch):
    storage = FakeStorage()
    storage.objects[(BANNERS, f"{WS_1}/wide.webp")] = b"img"
    calls = []
    deleted_at = "2026-12-29T12:00:00+00:00"
    purge_after = "2027-01-28T12:00:00+00:00"

    def rpc(name, params):
        calls.append((name, params))
        return {
            "result": "deleted",
            "workspaceId": WS_1,
            "deletedAt": deleted_at,
            "purgeAfter": purge_after,
            "revision": 2,
        }

    def table(name, _q):
        assert name == "workspace_memberships"
        return {"id": "m1", "role": "owner", "status": "active", "is_default": True}

    admin = _client_with_rpc(rpc, table, storage=storage)
    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: admin)

    result = workspace_members.execute_workspace_member_action(
        WorkspaceAction(
            action="delete-workspace",
            workspace_id=WS_1,
            workspace_name="Team Alpha",
            revision=1,
        ),
        make_user(USER_1),
    )

    assert result == {
        "success": True,
        "deletedAt": deleted_at,
        "purgeAfter": purge_after,
        "revision": 2,
    }
    assert calls == [
        (
            "soft_delete_workspace",
            {
                "p_workspace_id": WS_1,
                "p_actor_id": USER_1,
                "p_expected_name": "Team Alpha",
                "p_expected_revision": 1,
            },
        )
    ]
    assert (BANNERS, f"{WS_1}/wide.webp") in storage.objects


def test_repeated_soft_delete_returns_original_deadline_without_extending(monkeypatch):
    original_deleted = "2026-12-01T00:00:00+00:00"
    original_purge = "2026-12-31T00:00:00+00:00"

    def rpc(name, _params):
        assert name == "soft_delete_workspace"
        return {
            "result": "already_deleted",
            "workspaceId": WS_1,
            "deletedAt": original_deleted,
            "purgeAfter": original_purge,
            "revision": 2,
        }

    def table(name, _q):
        assert name == "workspace_memberships"
        return {"id": "m1", "role": "owner", "status": "active", "is_default": False}

    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: _client_with_rpc(rpc, table))

    result = workspace_members.execute_workspace_member_action(
        WorkspaceAction(action="delete-workspace", workspace_id=WS_1),
        make_user(USER_1),
    )
    assert result == {
        "success": True,
        "deletedAt": original_deleted,
        "purgeAfter": original_purge,
        "revision": 2,
    }


@pytest.mark.parametrize(
    ("rpc_result", "status_code", "code"),
    [
        ("not_found", 404, "not_found"),
        ("forbidden", 403, "forbidden"),
        ("revision_conflict", 409, "revision_conflict"),
        ("confirmation_mismatch", 422, "confirmation_mismatch"),
        ("purging", 404, "not_found"),
    ],
)
def test_soft_delete_maps_rpc_refusals(monkeypatch, rpc_result, status_code, code):
    def rpc(_name, _params):
        return {"result": rpc_result}

    def table(name, _q):
        assert name == "workspace_memberships"
        return {"id": "m1", "role": "owner", "status": "active", "is_default": True}

    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: _client_with_rpc(rpc, table))

    with pytest.raises(CodedError) as err:
        workspace_members.execute_workspace_member_action(
            WorkspaceAction(action="delete-workspace", workspace_id=WS_1),
            make_user(USER_1),
        )
    assert err.value.status_code == status_code
    assert err.value.code == code


def test_list_workspaces_excludes_deleted_workspaces(monkeypatch):
    def table(name, q):
        if name == "workspace_memberships":
            return [
                {"workspace_id": WS_1, "role": "owner", "is_default": True, "status": "active"},
                {"workspace_id": WS_2, "role": "reviewer", "is_default": False, "status": "active"},
            ]
        if name == "workspaces":
            assert q._filters.get("lifecycle_state") == "active"
            assert "deleted_at" in q._is_null
            return [
                {"id": WS_2, "name": "Live Team", "banner_url": None, "banner_placeholder": None}
            ]
        return []

    admin = _client_with_rpc(lambda *_: None, table)
    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: admin)
    monkeypatch.setattr(
        workspace_members,
        "_workspace_stats",
        lambda _admin, ids: {
            wid: {"memberCount": 1, "policyCount": 0, "lastActivityAt": None} for wid in ids
        },
    )

    result = workspace_members.execute_workspace_member_action(
        WorkspaceAction(action="list-workspaces"),
        make_user(USER_1),
    )

    assert [item["workspaceId"] for item in result["workspaces"]] == [WS_2]


def test_non_owner_member_can_leave_deleted_workspace(monkeypatch):
    deleted = []

    def rpc(name, _params):
        assert name == "is_workspace_active"
        return False

    def table(name, q):
        if name == "workspace_memberships":
            if q._op == "delete":
                deleted.append(q._filters)
                return []
            if q._op == "select":
                if q._filters.get("workspace_id") == WS_1:
                    return {"id": "m1", "role": "reviewer", "status": "active", "is_default": False}
                return []
        return []

    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: _client_with_rpc(rpc, table))
    monkeypatch.setattr(workspace_members.notifications, "member_removed", lambda *_, **__: None)
    monkeypatch.setattr(workspace_members.notifications, "notify_workspace", lambda *_, **__: None)

    result = workspace_members.execute_workspace_member_action(
        WorkspaceAction(action="leave-workspace", workspace_id=WS_1),
        make_user(USER_2),
    )
    assert result == {"success": True}
    assert deleted


def test_list_members_returns_404_for_deleted_workspace(monkeypatch):
    def rpc(name, _params):
        assert name == "is_workspace_active"
        return False

    def table(name, _q):
        assert name == "workspace_memberships"
        return {"id": "m1", "role": "owner", "status": "active", "is_default": True}

    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: _client_with_rpc(rpc, table))

    with pytest.raises(HTTPException) as err:
        workspace_members.execute_workspace_member_action(
            WorkspaceAction(action="list-members", workspace_id=WS_1),
            make_user(USER_1),
        )
    assert err.value.status_code == 404


def test_list_deleted_workspaces_paginates_with_cursor(monkeypatch):
    row1 = {
        "id": WS_2,
        "name": "Second",
        "deleted_at": "2026-12-20T00:00:00+00:00",
        "purge_after": "2027-01-19T00:00:00+00:00",
        "lifecycle_state": "deleted",
        "lifecycle_revision": 2,
    }
    row2 = {
        "id": WS_1,
        "name": "First",
        "deleted_at": "2026-12-19T00:00:00+00:00",
        "purge_after": "2027-01-18T00:00:00+00:00",
        "lifecycle_state": "deleted",
        "lifecycle_revision": 3,
    }

    def rpc(name, params):
        assert name == "list_deleted_workspaces"
        assert params["p_actor_id"] == USER_1
        assert params["p_limit"] == 1
        return [row1, row2]

    monkeypatch.setattr(workspace_lifecycle, "get_admin_client", lambda: _client_with_rpc(rpc))

    result = workspace_lifecycle.list_deleted(make_user(USER_1), cursor=None, limit=1)

    assert result["items"] == [
        {
            "id": WS_2,
            "name": "Second",
            "deletedAt": row1["deleted_at"],
            "purgeAfter": row1["purge_after"],
            "state": "deleted",
            "revision": 2,
        }
    ]
    assert result["nextCursor"] is not None
    padded = result["nextCursor"] + "=" * (-len(result["nextCursor"]) % 4)
    decoded = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    assert decoded == {"deletedAt": row1["deleted_at"], "id": WS_2}


def test_list_deleted_workspaces_rejects_bad_cursor(monkeypatch):
    monkeypatch.setattr(
        workspace_lifecycle, "get_admin_client", lambda: _client_with_rpc(lambda *_: [])
    )

    with pytest.raises(HTTPException) as err:
        workspace_lifecycle.list_deleted(make_user(USER_1), cursor="not-valid-base64!!!", limit=10)
    assert err.value.status_code == 422


def test_restore_workspace_succeeds_and_returns_metadata(monkeypatch):
    captured = []

    def rpc(name, params):
        captured.append((name, params))
        return {
            "result": "restored",
            "workspaceId": WS_1,
            "name": "Renamed Team",
            "state": "active",
            "revision": 3,
            "integrationState": "paused",
        }

    monkeypatch.setattr(workspace_lifecycle, "get_admin_client", lambda: _client_with_rpc(rpc))

    result = workspace_lifecycle.restore(
        make_user(USER_1),
        WS_1,
        RestoreWorkspaceInput(revision=2, name="  Renamed Team  "),
    )

    assert result == {
        "workspaceId": WS_1,
        "name": "Renamed Team",
        "state": "active",
        "revision": 3,
        "integrationState": "paused",
    }
    assert captured == [
        (
            "restore_workspace",
            {
                "p_workspace_id": WS_1,
                "p_actor_id": USER_1,
                "p_expected_revision": 2,
                "p_name": "Renamed Team",
            },
        )
    ]


@pytest.mark.parametrize(
    ("rpc_result", "status_code", "code"),
    [
        ("not_found", 404, "not_found"),
        ("restore_window_closed", 410, "restore_window_closed"),
        ("revision_conflict", 409, "revision_conflict"),
        ("not_deleted", 409, "already_active"),
        ("invalid_name", 422, "invalid_name"),
    ],
)
def test_restore_workspace_maps_errors(monkeypatch, rpc_result, status_code, code):
    monkeypatch.setattr(
        workspace_lifecycle,
        "get_admin_client",
        lambda: _client_with_rpc(lambda *_: {"result": rpc_result}),
    )

    with pytest.raises(CodedError) as err:
        workspace_lifecycle.restore(make_user(USER_1), WS_1, RestoreWorkspaceInput())
    assert err.value.status_code == status_code
    assert err.value.code == code


def test_restore_workspace_rejects_empty_rename():
    with pytest.raises(HTTPException) as err:
        workspace_lifecycle.restore(make_user(USER_1), WS_1, RestoreWorkspaceInput(name="   "))
    assert err.value.status_code == 422


def test_routes_list_deleted_and_restore(monkeypatch):
    user = make_user(USER_1)
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        monkeypatch.setattr(
            workspace_lifecycle,
            "list_deleted",
            lambda u, *, cursor, limit: {"items": [], "nextCursor": None},
        )
        monkeypatch.setattr(
            workspace_lifecycle,
            "restore",
            lambda u, wid, payload: {
                "workspaceId": wid,
                "name": payload.name or "Team",
                "state": "active",
                "revision": 3,
                "integrationState": "none",
            },
        )
        client = TestClient(app)
        listed = client.get("/api/v1/workspaces/deleted")
        assert listed.status_code == 200
        assert listed.json() == {"items": [], "nextCursor": None}

        restored = client.post(
            f"/api/v1/workspaces/{WS_1}/restore",
            json={"revision": 2, "name": "Back"},
        )
        assert restored.status_code == 200
        assert restored.json()["state"] == "active"
        assert restored.json()["name"] == "Back"
    finally:
        app.dependency_overrides.clear()


def test_github_webhook_ignores_deleted_workspace(monkeypatch):
    monkeypatch.setattr(
        github_webhooks.repository,
        "get_connection_by_installation",
        lambda _admin, _inst: {"id": "c1", "workspace_id": WS_1, "status": "active"},
    )
    monkeypatch.setattr(github_webhooks.workspaces_repo, "is_active", lambda _admin, wid: False)

    admin = _client_with_rpc(lambda *_: False)
    monkeypatch.setattr(github_webhooks, "get_admin_client", lambda: admin)
    status, delivery = github_webhooks.record_delivery(
        "deliv-1", "pull_request", {"installation": {"id": 99}, "action": "opened"}
    )
    assert (status, delivery) == ("ignored", None)
    assert github_webhooks._connection_for(admin, {"installation": {"id": 99}}) is None


def test_scan_import_skips_deleted_workspace(monkeypatch):
    monkeypatch.setattr(scan_import.workspaces_repo, "is_active", lambda _admin, wid: False)
    admin = _client_with_rpc(lambda *_: False)
    repo = {"id": "r1", "workspace_id": WS_1, "provider_repository_id": 123}
    client = MagicMock()

    assert (
        scan_import.import_run(
            admin,
            client,
            repo,
            {},
            {"id": 1, "run_attempt": 1, "head_sha": "a" * 40, "path": ".github/workflows/scan.yml"},
            source="webhook",
        )
        is False
    )
    assert scan_import.import_active_check(admin, client, repo, {}) is False
    client.workflow.assert_not_called()
    client.run.assert_not_called()


def test_purge_due_deletes_row_then_storage_and_finishes(monkeypatch):
    storage = FakeStorage()
    storage.objects[(BANNERS, f"{WS_1}/a-wide.webp")] = b"x"
    storage.objects[(BANNERS, f"{WS_2}/keep.webp")] = b"y"
    calls = []

    claimed = False

    def rpc(name, params):
        nonlocal claimed
        calls.append((name, params))
        if name == "claim_due_workspace_purges":
            if claimed:
                return []
            claimed = True
            return [
                {
                    "workspace_id": WS_1,
                    "workspace_name": "Old",
                    "state": "purging",
                    "attempts": 1,
                    "lease_token": "lease-1",
                }
            ]
        if name == "purge_workspace_row":
            return {"result": "db_deleted"}
        if name == "finish_workspace_purge":
            return {"result": "completed"}
        raise AssertionError(name)

    monkeypatch.setattr(
        workspace_lifecycle, "get_admin_client", lambda: _client_with_rpc(rpc, storage=storage)
    )

    failures = workspace_lifecycle.purge_due()

    assert failures == 0
    assert (BANNERS, f"{WS_1}/a-wide.webp") not in storage.objects
    assert (BANNERS, f"{WS_2}/keep.webp") in storage.objects
    assert [name for name, _ in calls] == [
        "claim_due_workspace_purges",
        "purge_workspace_row",
        "finish_workspace_purge",
        "claim_due_workspace_purges",
    ]
    assert calls[2][1]["p_error_type"] is None


def test_purge_due_retries_after_storage_failure_and_skips_deleted_row(monkeypatch):
    storage = FakeStorage()
    storage.objects[(BANNERS, f"{WS_1}/a-wide.webp")] = b"x"
    storage.fail.add(("remove", WS_1))
    calls = []

    claimed = False

    def rpc(name, params):
        nonlocal claimed
        calls.append((name, params))
        if name == "claim_due_workspace_purges":
            if claimed:
                return []
            claimed = True
            return [
                {
                    "workspace_id": WS_1,
                    "workspace_name": "Old",
                    "state": "db_deleted",
                    "attempts": 2,
                    "lease_token": "lease-2",
                }
            ]
        if name == "finish_workspace_purge":
            return {"result": "retry_scheduled"}
        raise AssertionError(f"unexpected rpc {name}")

    monkeypatch.setattr(
        workspace_lifecycle, "get_admin_client", lambda: _client_with_rpc(rpc, storage=storage)
    )

    failures = workspace_lifecycle.purge_due()

    assert failures == 1
    assert [name for name, _ in calls] == [
        "claim_due_workspace_purges",
        "finish_workspace_purge",
        "claim_due_workspace_purges",
    ]
    assert calls[1][1]["p_error_type"] == "RuntimeError"


def test_remove_all_files_checked_raises_when_storage_fails():
    storage = FakeStorage()
    storage.objects[(BANNERS, f"{WS_1}/a.webp")] = b"x"
    storage.fail.add(("list", WS_1))
    admin = SimpleNamespace(storage=storage)

    with pytest.raises(RuntimeError):
        workspace_images.remove_all_files_checked(admin, WS_1)


def test_purge_deleted_workspaces_job_registered_and_runs_as_system():
    from policydesk_api.jobs import purge_deleted_workspaces, runner

    assert any(job.name == "purge_deleted_workspaces" for job in runner.JOBS)
    assert callable(purge_deleted_workspaces.main)


def test_purge_due_drains_multiple_batches(monkeypatch):
    storage = FakeStorage()
    batches = [
        [
            {
                "workspace_id": WS_1,
                "workspace_name": "First",
                "state": "purging",
                "attempts": 1,
                "lease_token": "l1",
            }
        ],
        [
            {
                "workspace_id": WS_2,
                "workspace_name": "Second",
                "state": "purging",
                "attempts": 1,
                "lease_token": "l2",
            }
        ],
        [],
    ]
    purged = []

    def rpc(name, params):
        if name == "claim_due_workspace_purges":
            return batches.pop(0)
        if name == "purge_workspace_row":
            purged.append(params["p_workspace_id"])
            return {"result": "db_deleted"}
        if name == "finish_workspace_purge":
            return {"result": "completed"}
        raise AssertionError(name)

    monkeypatch.setattr(
        workspace_lifecycle, "get_admin_client", lambda: _client_with_rpc(rpc, storage=storage)
    )

    assert workspace_lifecycle.purge_due(batch_size=1) == 0
    assert purged == [WS_1, WS_2]


def test_github_app_may_replace_treats_deleted_workspace_as_platform_only(monkeypatch):
    from policydesk_api.services import github_app_setup

    monkeypatch.setattr(github_app_setup.workspaces_repo, "is_active", lambda _a, _w: False)
    monkeypatch.setattr(github_app_setup, "is_active_owner", lambda _a, _w, _u: True)
    monkeypatch.setattr(
        github_app_setup.platform_setup, "is_platform_owner", lambda uid: uid == USER_2
    )
    admin = _client_with_rpc(lambda *_: False)

    assert github_app_setup._may_replace(admin, WS_1, USER_1) is False
    assert github_app_setup._may_replace(admin, WS_1, USER_2) is True


def test_github_webhook_ignores_paused_connection_on_active_workspace(monkeypatch):
    monkeypatch.setattr(
        github_webhooks.repository,
        "get_connection_by_installation",
        lambda _admin, _inst: {
            "id": "c1",
            "workspace_id": WS_1,
            "status": "active",
            "paused_at": "2026-12-29T12:00:00+00:00",
        },
    )
    monkeypatch.setattr(github_webhooks.workspaces_repo, "is_active", lambda _admin, wid: True)
    admin = _client_with_rpc(lambda *_: True)

    assert github_webhooks._connection_for(admin, {"installation": {"id": 99}}) is None


def test_list_policies_ending_on_excludes_deleted_workspaces(monkeypatch):
    from policydesk_api.repositories import policies as policies_repo

    rows = [
        {
            "id": "p1",
            "workspace_id": WS_1,
            "owner_id": USER_1,
            "name": "A",
            "effective_until": "2027-01-01",
        },
        {
            "id": "p2",
            "workspace_id": WS_2,
            "owner_id": USER_2,
            "name": "B",
            "effective_until": "2027-01-01",
        },
    ]
    monkeypatch.setattr(policies_repo, "fetch_all_rows_by_id", lambda _fn: rows)
    monkeypatch.setattr(policies_repo.workspaces_repo, "filter_active_ids", lambda _c, _ids: {WS_2})

    result = policies_repo.list_policies_ending_on(
        _client_with_rpc(lambda *_: True), ["2027-01-01"]
    )
    assert [row["id"] for row in result] == ["p2"]


def test_reconcile_pr_skips_paused_connection_before_github_calls(monkeypatch):
    from policydesk_api.services import scan_reconciliation

    monkeypatch.setattr(
        scan_reconciliation,
        "get_admin_client",
        lambda: _client_with_rpc(lambda *_: True),
    )
    monkeypatch.setattr(
        scan_reconciliation.repository,
        "get_repository_row",
        lambda *_a: {"id": "r1", "connection_id": "c1", "is_linked": True},
    )
    monkeypatch.setattr(scan_reconciliation, "_claim_head", lambda *_a: True)
    monkeypatch.setattr(
        scan_reconciliation.repository,
        "get_connection_row",
        lambda *_a: {
            "id": "c1",
            "status": "active",
            "paused_at": "2026-12-29T12:00:00+00:00",
        },
    )
    called = False

    def fail_github(*_a, **_kw):
        nonlocal called
        called = True
        raise AssertionError("GitHub client must not be created for a paused connection")

    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", fail_github)

    scan_reconciliation.reconcile_pr(WS_1, "r1", 12, "a" * 40)
    assert called is False


def test_pull_requests_get_target_rejects_paused_connection(monkeypatch):
    from policydesk_api.services import pull_requests

    monkeypatch.setattr(
        pull_requests, "require_reviewer_or_above", lambda *_a: {"role": "reviewer"}
    )
    monkeypatch.setattr(
        pull_requests.repository, "get_review_request_row", lambda *_a: {"repository_id": "r1"}
    )
    monkeypatch.setattr(
        pull_requests.repository,
        "get_repository_row",
        lambda *_a: {"id": "r1", "connection_id": "c1", "is_linked": True},
    )
    monkeypatch.setattr(
        pull_requests.repository,
        "get_connection_row",
        lambda *_a: {
            "id": "c1",
            "status": "active",
            "paused_at": "2026-12-29T12:00:00+00:00",
        },
    )

    with pytest.raises(HTTPException) as err:
        pull_requests.get_target(make_user(USER_1), WS_1, "req-1")
    assert err.value.status_code == 409
    assert "paused" in err.value.detail.lower()


def test_installation_webhook_updates_status_even_while_paused(monkeypatch):
    conn = {
        "id": "c1",
        "workspace_id": WS_1,
        "installation_id": 99,
        "status": "suspended",
        "paused_at": "2026-12-29T12:00:00+00:00",
    }
    updates = []
    monkeypatch.setattr(
        github_webhooks.repository, "get_connection_by_installation", lambda _a, _i: conn
    )
    monkeypatch.setattr(github_webhooks.workspaces_repo, "is_active", lambda _a, _w: True)
    monkeypatch.setattr(
        github_webhooks.repository,
        "create_delivery_row",
        lambda *_a: {"id": "d1", "delivery_id": "del-1", "event": "installation"},
    )
    monkeypatch.setattr(
        github_webhooks.repository,
        "update_connection_status",
        lambda _a, cid, wid, status: updates.append((cid, wid, status)),
    )
    monkeypatch.setattr(
        github_webhooks, "get_admin_client", lambda: _client_with_rpc(lambda *_: True)
    )

    status, delivery = github_webhooks.record_delivery(
        "del-1", "installation", {"installation": {"id": 99}, "action": "unsuspend"}
    )
    assert status == "accepted"
    assert delivery is not None
    outcome = github_webhooks._handle_installation(
        _client_with_rpc(lambda *_: True),
        {"installation": {"id": 99}, "action": "unsuspend"},
    )
    assert outcome == "processed"
    assert updates == [("c1", WS_1, "active")]
    # Data webhooks must still be ignored while paused_at is set.
    assert (
        github_webhooks._connection_for(
            _client_with_rpc(lambda *_: True), {"installation": {"id": 99}}
        )
        is None
    )


def test_clear_connection_pause_uses_expected_paused_at_cas():
    from policydesk_api.repositories import repository_integrations

    filters = []

    class Query:
        def update(self, values):
            filters.append(("update", values))
            return self

        def eq(self, key, value):
            filters.append(("eq", key, value))
            return self

        def execute(self):
            return SimpleNamespace(data=[])

    admin = SimpleNamespace(table=lambda name: Query())
    ts = "2026-12-29T12:00:00.123456+00:00"
    repository_integrations.clear_connection_pause(admin, "c1", WS_1, ts)

    assert ("eq", "id", "c1") in filters
    assert ("eq", "workspace_id", WS_1) in filters
    assert ("eq", "paused_at", ts) in filters


def test_sync_connection_passes_initial_paused_at_to_clear(monkeypatch):
    from policydesk_api.services import repository_connections

    ts = "2026-12-29T12:00:00.123456+00:00"
    conn = {"id": "c1", "workspace_id": WS_1, "status": "active", "paused_at": ts}
    cleared = []
    monkeypatch.setattr(
        repository_connections, "require_github_connection_manager", lambda *_a: None
    )
    monkeypatch.setattr(repository_connections, "_get_connection", lambda *_a: conn)
    monkeypatch.setattr(repository_connections.repository_sync, "sync_connection", lambda _c: None)
    monkeypatch.setattr(repository_connections, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        repository_connections.repository,
        "clear_connection_pause",
        lambda _a, cid, wid, expected: cleared.append((cid, wid, expected)),
    )
    monkeypatch.setattr(repository_connections, "list_connection", lambda *_a: {"ok": True})

    assert repository_connections.sync_connection(make_user(USER_1), WS_1, "c1") == {"ok": True}
    assert cleared == [("c1", WS_1, ts)]


def test_scanner_repository_connection_hides_paused_connection(monkeypatch):
    from policydesk_api.api.v1.routes import scanner_repository

    paused = {
        "id": "c1",
        "workspace_id": WS_1,
        "status": "active",
        "paused_at": "2026-12-29T12:00:00+00:00",
    }
    active = {"id": "c1", "workspace_id": WS_1, "status": "active", "paused_at": None}
    repo = {"connection_id": "c1", "workspace_id": WS_1}

    monkeypatch.setattr(scanner_repository.repositories, "get_connection_row", lambda *_a: paused)
    assert scanner_repository._connection(make_user(USER_1), repo) is None

    monkeypatch.setattr(scanner_repository.repositories, "get_connection_row", lambda *_a: active)
    assert scanner_repository._connection(make_user(USER_1), repo) == active


def test_sync_connection_refreshes_live_status_for_paused_suspended_connection(monkeypatch):
    from policydesk_api.services import repository_connections

    ts = "2026-12-29T12:00:00.123456+00:00"
    conn = {
        "id": "c1",
        "workspace_id": WS_1,
        "installation_id": 77,
        "status": "suspended",
        "paused_at": ts,
    }
    status_updates = []
    synced = []
    cleared = []

    app = SimpleNamespace(get_installation=lambda _iid: SimpleNamespace(suspended=False))
    monkeypatch.setattr(
        repository_connections, "require_github_connection_manager", lambda *_a: None
    )
    monkeypatch.setattr(repository_connections, "_get_connection", lambda *_a: conn)
    monkeypatch.setattr(repository_connections, "_configured_app", lambda: app)
    monkeypatch.setattr(repository_connections, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        repository_connections.repository,
        "update_connection_status",
        lambda _a, cid, wid, status: status_updates.append((cid, wid, status)),
    )
    monkeypatch.setattr(
        repository_connections.repository_sync,
        "sync_connection",
        lambda c: synced.append(c["status"]),
    )
    monkeypatch.setattr(
        repository_connections.repository,
        "clear_connection_pause",
        lambda _a, cid, wid, expected: cleared.append((cid, wid, expected)),
    )
    monkeypatch.setattr(repository_connections, "list_connection", lambda *_a: {"ok": True})

    assert repository_connections.sync_connection(make_user(USER_1), WS_1, "c1") == {"ok": True}
    assert status_updates == [("c1", WS_1, "active")]
    assert synced == ["active"]
    assert cleared == [("c1", WS_1, ts)]


def test_sync_connection_keeps_paused_suspended_connection_blocked_if_still_suspended(monkeypatch):
    from policydesk_api.services import repository_connections

    ts = "2026-12-29T12:00:00.123456+00:00"
    conn = {
        "id": "c1",
        "workspace_id": WS_1,
        "installation_id": 77,
        "status": "suspended",
        "paused_at": ts,
    }
    cleared = []
    app = SimpleNamespace(get_installation=lambda _iid: SimpleNamespace(suspended=True))
    monkeypatch.setattr(
        repository_connections, "require_github_connection_manager", lambda *_a: None
    )
    monkeypatch.setattr(repository_connections, "_get_connection", lambda *_a: conn)
    monkeypatch.setattr(repository_connections, "_configured_app", lambda: app)
    monkeypatch.setattr(
        repository_connections.repository,
        "clear_connection_pause",
        lambda *_a: cleared.append(True),
    )

    with pytest.raises(HTTPException) as err:
        repository_connections.sync_connection(make_user(USER_1), WS_1, "c1")
    assert err.value.status_code == 409
    assert cleared == []


def test_installation_webhook_ignored_while_workspace_inactive(monkeypatch):
    conn = {
        "id": "c1",
        "workspace_id": WS_1,
        "installation_id": 99,
        "status": "suspended",
        "paused_at": "2026-12-29T12:00:00+00:00",
    }
    monkeypatch.setattr(
        github_webhooks.repository, "get_connection_by_installation", lambda _a, _i: conn
    )
    monkeypatch.setattr(github_webhooks.workspaces_repo, "is_active", lambda _a, _w: False)
    monkeypatch.setattr(
        github_webhooks, "get_admin_client", lambda: _client_with_rpc(lambda *_: False)
    )

    status, delivery = github_webhooks.record_delivery(
        "del-inactive", "installation", {"installation": {"id": 99}, "action": "unsuspend"}
    )
    assert (status, delivery) == ("ignored", None)
