"""Unit tests for KAN-159 delete my account lifecycle, guards, scrubbing, and receipts."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.config import get_settings
from policydesk_api.main import app
from policydesk_api.services import account_deletion, profile_images
from tests.unit.conftest import make_user
from tests.unit.test_picture_backfill import FakeStorage

USER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
USER_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
WS_1 = "11111111-1111-4111-8111-111111111111"
WS_2 = "22222222-2222-4222-8222-222222222222"
TOKEN_HEX = "a" * 64
STATUS_HEX = "b" * 64
IDEMPOTENCY_KEY = "req-account-delete-001"
MIGRATION_PATH = (
    Path(__file__).parents[2] / "supabase" / "migrations" / "20270203000000_account_deletion.sql"
)


@pytest.fixture
def client():
    user = make_user(user_id=USER_1, name="Alice")
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        with TestClient(app) as test_client:
            yield test_client, user
    finally:
        app.dependency_overrides.clear()


@pytest.fixture
def auth_settings(monkeypatch):
    settings = get_settings().model_copy(
        update={
            "supabase_url": "https://supabase.test",
            "supabase_anon_key": "anon-test-key",
            "supabase_service_role_key": "service-test-key",
        }
    )
    monkeypatch.setattr(account_deletion, "get_settings", lambda: settings)
    monkeypatch.setattr("policydesk_api.api.v1.routes.auth.get_settings", lambda: settings)
    return settings


def test_preview_returns_blockers_and_counts(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(
        account_deletion.repo,
        "preview",
        lambda _admin, user_id: {
            "result": "ok",
            "canDelete": False,
            "blockers": [
                {"kind": "platform_owner"},
                {
                    "kind": "workspace_owner",
                    "workspaceId": WS_1,
                    "name": "Acme",
                    "state": "active",
                },
                {
                    "kind": "workspace_owner",
                    "workspaceId": WS_2,
                    "name": "Old Team",
                    "state": "deleted",
                },
            ],
            "affectedKeyCount": 3,
            "affectedWorkspaceCount": 2,
            "revision": 42,
            "hasVerifiedMfa": False,
        },
    )
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())

    resp = test_client.get("/api/v1/auth/me/account-deletion")

    assert resp.status_code == 200
    assert resp.json() == {
        "canDelete": False,
        "blockers": [
            {"kind": "platform_owner"},
            {
                "kind": "workspace_owner",
                "workspaceId": WS_1,
                "name": "Acme",
                "state": "active",
            },
            {
                "kind": "workspace_owner",
                "workspaceId": WS_2,
                "name": "Old Team",
                "state": "deleted",
            },
        ],
        "affectedKeyCount": 3,
        "affectedWorkspaceCount": 2,
        "revision": 42,
    }


def test_preview_when_already_deleting_returns_409(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(
        account_deletion.repo,
        "preview",
        lambda _admin, _user_id: {"result": "deleting"},
    )

    resp = test_client.get("/api/v1/auth/me/account-deletion")

    assert resp.status_code == 409
    assert resp.json()["code"] == "deletion_in_progress"


def test_confirmation_rejects_wrong_password(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(account_deletion.passwords, "reset_pending", lambda _uid: False)
    monkeypatch.setattr(
        account_deletion.passwords, "current_password_matches", lambda _uid, _pw: False
    )
    monkeypatch.setattr(
        account_deletion,
        "_rate_limit_overrides",
        lambda: {},
    )

    resp = test_client.post(
        "/api/v1/auth/me/account-deletion/confirmation",
        json={"currentPassword": "wrong-password", "revision": 42},
    )

    assert resp.status_code == 400
    assert resp.json()["code"] == "current_password_incorrect"


def test_confirmation_rejects_when_reset_in_progress(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion.passwords, "reset_pending", lambda _uid: True)

    resp = test_client.post(
        "/api/v1/auth/me/account-deletion/confirmation",
        json={"currentPassword": "correct-password", "revision": 42},
    )

    assert resp.status_code == 409
    assert resp.json()["code"] == "recovery_in_progress"


def test_confirmation_rejects_malformed_totp_code(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion.passwords, "reset_pending", lambda _uid: False)
    monkeypatch.setattr(account_deletion, "_rate_limit_overrides", lambda: {})
    monkeypatch.setattr(
        account_deletion.passwords, "current_password_matches", lambda _uid, _pw: True
    )

    resp = test_client.post(
        "/api/v1/auth/me/account-deletion/confirmation",
        json={"currentPassword": "correct-password", "totpCode": "abc", "revision": 42},
    )

    assert resp.status_code == 422
    assert resp.json()["code"] == "mfa_code_invalid"


def test_confirmation_fails_closed_when_mfa_enrolled(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(account_deletion.passwords, "reset_pending", lambda _uid: False)
    monkeypatch.setattr(account_deletion, "_rate_limit_overrides", lambda: {})
    monkeypatch.setattr(
        account_deletion.passwords, "current_password_matches", lambda _uid, _pw: True
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "preview",
        lambda _admin, _uid: {
            "result": "ok",
            "canDelete": True,
            "blockers": [],
            "affectedKeyCount": 0,
            "affectedWorkspaceCount": 0,
            "revision": 42,
            "hasVerifiedMfa": True,
        },
    )

    resp = test_client.post(
        "/api/v1/auth/me/account-deletion/confirmation",
        json={"currentPassword": "correct-password", "totpCode": "123456", "revision": 42},
    )

    assert resp.status_code == 403
    assert resp.json()["code"] == "proof_required"


def test_confirmation_rejects_blocking_owner_and_revision_conflict(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(account_deletion.passwords, "reset_pending", lambda _uid: False)
    monkeypatch.setattr(account_deletion, "_rate_limit_overrides", lambda: {})
    monkeypatch.setattr(
        account_deletion.passwords, "current_password_matches", lambda _uid, _pw: True
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "preview",
        lambda _admin, _uid: {
            "result": "ok",
            "canDelete": False,
            "blockers": [{"kind": "platform_owner"}],
            "affectedKeyCount": 0,
            "affectedWorkspaceCount": 0,
            "revision": 42,
            "hasVerifiedMfa": False,
        },
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "issue_confirmation",
        lambda *_args, **_kwargs: {
            "result": "owner_transfer_required",
            "blockers": [{"kind": "platform_owner"}],
            "revision": 42,
        },
    )

    resp = test_client.post(
        "/api/v1/auth/me/account-deletion/confirmation",
        json={"currentPassword": "correct-password", "revision": 42},
    )
    assert resp.status_code == 409
    assert resp.json()["code"] == "owner_transfer_required"
    assert resp.json()["blockers"] == [{"kind": "platform_owner"}]

    monkeypatch.setattr(
        account_deletion.repo,
        "issue_confirmation",
        lambda *_args, **_kwargs: {"result": "revision_conflict", "revision": 99},
    )
    conflict = test_client.post(
        "/api/v1/auth/me/account-deletion/confirmation",
        json={"currentPassword": "correct-password", "revision": 42},
    )
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "revision_conflict"


def test_confirmation_issues_digest_only_token_and_discards_grant_fallback(
    client, monkeypatch, auth_settings
):
    test_client, _user = client
    expires_at = (datetime.now(UTC) + timedelta(minutes=10)).isoformat()
    seen: dict = {}

    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(account_deletion.passwords, "reset_pending", lambda _uid: False)
    monkeypatch.setattr(account_deletion, "_rate_limit_overrides", lambda: {})
    monkeypatch.setattr(
        account_deletion.passwords, "current_password_matches", lambda _uid, _pw: None
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "preview",
        lambda _admin, _uid: {
            "result": "ok",
            "canDelete": True,
            "blockers": [],
            "affectedKeyCount": 1,
            "affectedWorkspaceCount": 1,
            "revision": 7,
            "hasVerifiedMfa": False,
        },
    )

    def fake_issue(_admin, user_id, revision, token_digest, ttl_seconds):
        seen.update(
            user_id=user_id,
            revision=revision,
            token_digest=token_digest,
            ttl_seconds=ttl_seconds,
        )
        return {"result": "issued", "expiresAt": expires_at}

    monkeypatch.setattr(account_deletion.repo, "issue_confirmation", fake_issue)

    with respx.mock(base_url="https://supabase.test/auth/v1") as mock_auth:
        mock_auth.post("/token?grant_type=password").mock(
            return_value=httpx.Response(200, json={"access_token": "temp-token"})
        )
        logout = mock_auth.post("/logout?scope=local").mock(return_value=httpx.Response(204))

        resp = test_client.post(
            "/api/v1/auth/me/account-deletion/confirmation",
            json={"currentPassword": "correct-password", "revision": 7},
        )

    assert resp.status_code == 201
    body = resp.json()
    assert len(body["confirmationToken"]) == 64
    assert body["expiresAt"] == expires_at
    assert seen["token_digest"] != body["confirmationToken"]
    assert seen["user_id"] == USER_1
    assert seen["revision"] == 7
    assert logout.called


def test_accept_requires_exact_typed_confirmation_and_idempotency_key(client):
    test_client, _user = client

    bad_word = test_client.post(
        "/api/v1/auth/me/account-deletion",
        headers={"Idempotency-Key": IDEMPOTENCY_KEY},
        json={
            "confirmationToken": TOKEN_HEX,
            "revision": 7,
            "typedConfirmation": "delete",
        },
    )
    assert bad_word.status_code == 422

    missing_key = test_client.post(
        "/api/v1/auth/me/account-deletion",
        json={
            "confirmationToken": TOKEN_HEX,
            "revision": 7,
            "typedConfirmation": "DELETE",
        },
    )
    assert missing_key.status_code == 422


def test_accept_maps_proof_race_and_in_progress_errors(client, monkeypatch):
    test_client, _user = client
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())

    monkeypatch.setattr(
        account_deletion.repo,
        "accept",
        lambda *_args, **_kwargs: {"result": "proof_required"},
    )
    r1 = test_client.post(
        "/api/v1/auth/me/account-deletion",
        headers={"Idempotency-Key": IDEMPOTENCY_KEY},
        json={"confirmationToken": TOKEN_HEX, "revision": 7, "typedConfirmation": "DELETE"},
    )
    assert r1.status_code == 403
    assert r1.json()["code"] == "proof_required"

    monkeypatch.setattr(
        account_deletion.repo,
        "accept",
        lambda *_args, **_kwargs: {
            "result": "owner_transfer_required",
            "blockers": [
                {"kind": "workspace_owner", "workspaceId": WS_1, "name": "Acme", "state": "active"}
            ],
        },
    )
    r2 = test_client.post(
        "/api/v1/auth/me/account-deletion",
        headers={"Idempotency-Key": IDEMPOTENCY_KEY},
        json={"confirmationToken": TOKEN_HEX, "revision": 7, "typedConfirmation": "DELETE"},
    )
    assert r2.status_code == 409
    assert r2.json()["code"] == "owner_transfer_required"
    assert r2.json()["blockers"][0]["workspaceId"] == WS_1

    monkeypatch.setattr(
        account_deletion.repo,
        "accept",
        lambda *_args, **_kwargs: {"result": "deletion_in_progress"},
    )
    r3 = test_client.post(
        "/api/v1/auth/me/account-deletion",
        headers={"Idempotency-Key": IDEMPOTENCY_KEY},
        json={"confirmationToken": TOKEN_HEX, "revision": 7, "typedConfirmation": "DELETE"},
    )
    assert r3.status_code == 409
    assert r3.json()["code"] == "deletion_in_progress"


def test_accept_returns_202_and_runs_storage_and_auth_cleanup(client, monkeypatch, auth_settings):
    test_client, _user = client
    expires_at = (datetime.now(UTC) + timedelta(hours=24)).isoformat()
    progress_calls: list[tuple] = []

    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(
        account_deletion.repo,
        "accept",
        lambda *_args, **_kwargs: {
            "result": "accepted",
            "state": "deleting",
            "expiresAt": expires_at,
        },
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "claim_job",
        lambda _admin, user_id, lease_seconds=300: {
            "user_id": user_id,
            "state": "deleting",
            "attempts": 1,
            "lease_token": "lease-1",
            "storage_cleaned_at": None,
            "auth_deleted_at": None,
        },
    )
    monkeypatch.setattr(
        account_deletion.profile_images,
        "remove_all_files_checked",
        lambda _admin, user_id: progress_calls.append(("avatar_removed", user_id)),
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "mark_progress",
        lambda _admin, user_id, lease_token, step, error_type=None: (
            progress_calls.append((step, user_id, lease_token, error_type)) or {"result": step}
        ),
    )

    with respx.mock(base_url="https://supabase.test/auth/v1") as mock_auth:
        delete_user = mock_auth.delete(f"/admin/users/{USER_1}").mock(
            return_value=httpx.Response(200, json={})
        )
        resp = test_client.post(
            "/api/v1/auth/me/account-deletion",
            headers={"Idempotency-Key": IDEMPOTENCY_KEY},
            json={"confirmationToken": TOKEN_HEX, "revision": 7, "typedConfirmation": "DELETE"},
        )

    assert resp.status_code == 202
    body = resp.json()
    assert body["state"] == "deleting"
    assert len(body["statusToken"]) == 64
    assert body["expiresAt"] == expires_at
    assert delete_user.called
    assert progress_calls == [
        ("avatar_removed", USER_1),
        ("storage_cleaned", USER_1, "lease-1", None),
        ("avatar_removed", USER_1),
        ("completed", USER_1, "lease-1", None),
    ]


def test_accept_survives_cleanup_failure_and_schedules_retry(client, monkeypatch, auth_settings):
    test_client, _user = client
    expires_at = (datetime.now(UTC) + timedelta(hours=24)).isoformat()
    progress_calls: list[tuple] = []

    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(
        account_deletion.repo,
        "accept",
        lambda *_args, **_kwargs: {
            "result": "accepted",
            "state": "deleting",
            "expiresAt": expires_at,
        },
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "claim_job",
        lambda _admin, user_id, lease_seconds=300: {
            "user_id": user_id,
            "state": "deleting",
            "attempts": 1,
            "lease_token": "lease-2",
            "storage_cleaned_at": None,
            "auth_deleted_at": None,
        },
    )

    def boom(_admin, _user_id):
        raise RuntimeError("storage down")

    monkeypatch.setattr(account_deletion.profile_images, "remove_all_files_checked", boom)
    monkeypatch.setattr(
        account_deletion.repo,
        "mark_progress",
        lambda _admin, user_id, lease_token, step, error_type=None: (
            progress_calls.append((step, error_type)) or {"result": "retry_scheduled"}
        ),
    )

    resp = test_client.post(
        "/api/v1/auth/me/account-deletion",
        headers={"Idempotency-Key": IDEMPOTENCY_KEY},
        json={"confirmationToken": TOKEN_HEX, "revision": 7, "typedConfirmation": "DELETE"},
    )

    assert resp.status_code == 202
    assert resp.json()["state"] == "deleting"
    assert progress_calls == [("retry", "RuntimeError")]


def test_status_receipt_does_not_require_auth(monkeypatch):
    app.dependency_overrides.clear()
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(
        account_deletion.repo,
        "status",
        lambda _admin, digest: (
            {"result": "ok", "state": "deleted"}
            if digest == account_deletion.account_proofs.digest_of(STATUS_HEX)
            else {"result": "not_found"}
        ),
    )

    with TestClient(app) as anon_client:
        ok = anon_client.post(
            "/api/v1/auth/account-deletion-status", json={"statusToken": STATUS_HEX}
        )
        missing = anon_client.post(
            "/api/v1/auth/account-deletion-status", json={"statusToken": "c" * 64}
        )
        bad = anon_client.post(
            "/api/v1/auth/account-deletion-status", json={"statusToken": "short"}
        )

    assert ok.status_code == 200
    assert ok.json() == {"state": "deleted"}
    assert missing.status_code == 404
    assert missing.json()["code"] == "receipt_unavailable"
    assert bad.status_code == 422


def test_avatar_remove_all_files_checked_only_deletes_target_user():
    storage = FakeStorage()
    storage.objects = {
        ("avatars", f"{USER_1}/one.webp"): b"1",
        ("avatars", f"{USER_1}/nested/two.webp"): b"2",
        ("avatars", f"{USER_2}/other.webp"): b"3",
    }
    admin = MagicMock()
    admin.storage = storage

    profile_images.remove_all_files_checked(admin, USER_1)

    assert storage.objects == {("avatars", f"{USER_2}/other.webp"): b"3"}


def test_purge_due_treats_auth_404_as_deleted_and_verifies_in_db(monkeypatch, auth_settings):
    calls: list[tuple] = []
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(
        account_deletion.repo,
        "claim_due",
        lambda _admin, limit=25, lease_seconds=300: (
            [
                {
                    "user_id": USER_1,
                    "state": "storage_cleaned",
                    "attempts": 2,
                    "lease_token": "lease-3",
                    "storage_cleaned_at": "2026-12-29T00:00:00+00:00",
                    "auth_deleted_at": None,
                }
            ]
            if not calls
            else []
        ),
    )
    monkeypatch.setattr(
        account_deletion.profile_images,
        "remove_all_files_checked",
        lambda _admin, user_id: calls.append(("final_storage_sweep", user_id)),
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "mark_progress",
        lambda _admin, user_id, lease_token, step, error_type=None: (
            calls.append((step, error_type)) or {"result": "deleted"}
        ),
    )

    with respx.mock(base_url="https://supabase.test/auth/v1") as mock_auth:
        mock_auth.delete(f"/admin/users/{USER_1}").mock(return_value=httpx.Response(404, json={}))
        failures = account_deletion.purge_due()

    assert failures == 0
    assert calls == [("final_storage_sweep", USER_1), ("completed", None)]


def test_purge_due_retries_if_db_says_auth_user_still_exists(monkeypatch, auth_settings):
    calls: list[tuple] = []
    monkeypatch.setattr(account_deletion, "get_admin_client", lambda: MagicMock())
    monkeypatch.setattr(
        account_deletion.repo,
        "claim_due",
        lambda _admin, limit=25, lease_seconds=300: (
            [
                {
                    "user_id": USER_1,
                    "state": "storage_cleaned",
                    "attempts": 1,
                    "lease_token": "lease-4",
                    "storage_cleaned_at": "2026-12-29T00:00:00+00:00",
                    "auth_deleted_at": None,
                }
            ]
            if not calls
            else []
        ),
    )
    monkeypatch.setattr(
        account_deletion.profile_images,
        "remove_all_files_checked",
        lambda _admin, user_id: calls.append(("final_storage_sweep", user_id)),
    )
    monkeypatch.setattr(
        account_deletion.repo,
        "mark_progress",
        lambda _admin, user_id, lease_token, step, error_type=None: (
            calls.append((step, error_type))
            or (
                {"result": "auth_user_still_exists"}
                if step == "completed"
                else {"result": "retry_scheduled"}
            )
        ),
    )

    with respx.mock(base_url="https://supabase.test/auth/v1") as mock_auth:
        mock_auth.delete(f"/admin/users/{USER_1}").mock(return_value=httpx.Response(200, json={}))
        failures = account_deletion.purge_due()

    assert failures == 1
    assert calls == [
        ("final_storage_sweep", USER_1),
        ("completed", None),
        ("retry", "AuthUserStillExists"),
    ]


def test_account_deletion_migration_guards_and_privacy_invariants():
    import re

    sql = MIGRATION_PATH.read_text()
    stripped = re.sub(r"--[^\n]*", "", sql).lower()

    assert "api_keys_created_by_active_idx" in stripped
    assert "create table private.account_deletion_jobs" in stripped
    assert "create table private.account_deletion_confirmations" in stripped
    assert "prevent_owner_auth_deletion" in stripped
    assert "account.deleted" in stripped
    assert "workspace_audit_log" not in stripped
    # No email/password columns in the retained deletion job metadata table.
    jobs_block = stripped.split("create table private.account_deletion_jobs")[1].split(");")[0]
    assert "email" not in jobs_block
    assert "password" not in jobs_block
    # Triggers lock parent rows in deletion order before checking deletion state.
    api_key_trigger = stripped.split("create or replace function public.enforce_api_key_limit")[
        1
    ].split("create or replace function public.enforce_announcement_rules")[0]
    assert "for share" in api_key_trigger and "for key share" in api_key_trigger
    assert api_key_trigger.index("for share") < api_key_trigger.index("for key share")
    assert api_key_trigger.index("for key share") < api_key_trigger.index("account_deletion_jobs")
    membership_trigger = stripped.split(
        "create function public.prevent_deleting_account_membership_grant"
    )[1].split("drop trigger if exists prevent_deleting_account_membership_grant")[0]
    assert "for share" in membership_trigger and "for key share" in membership_trigger
    assert membership_trigger.index("for share") < membership_trigger.index("for key share")
    assert membership_trigger.index("for key share") < membership_trigger.index(
        "account_deletion_jobs"
    )
    # Acceptance rechecks hasVerifiedMfa after locking, scrubs name snapshots, and cancels
    # invites created by the deleting user before clearing creator.
    accept_block = stripped.split("create function public.accept_account_deletion")[1].split(
        "create function public.claim_account_deletion_job"
    )[0]
    assert "hasverifiedmfa" in accept_block
    assert "created_by = v_deleted_label" in accept_block
    assert "created_by_name = v_deleted_label" in accept_block
    assert "create or replace function public.enforce_policy_version_bump" in stripped
    assert "set cancelled_at = v_now" in accept_block
    assert accept_block.index("delete from public.workspace_memberships") < accept_block.index(
        "set creator = null"
    )
