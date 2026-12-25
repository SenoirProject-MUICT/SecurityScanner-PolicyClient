"""Unit tests for writer-only policy deletion and label management rules."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.services import labels, policies

WORKSPACE = "workspace-1"


def make_user(user_id: str = "user-1") -> AuthenticatedUser:
    return AuthenticatedUser(
        id=user_id,
        email=f"{user_id}@example.com",
        name="User",
        access_token="token",
        supabase=SimpleNamespace(),
    )


def forbid_writer(_client, _workspace_id, _user_id, detail: str) -> None:
    raise HTTPException(status_code=403, detail=detail)


def test_delete_policy_requires_a_writer(monkeypatch):
    deleted = []
    monkeypatch.setattr(policies, "require_security_admin_or_owner", forbid_writer)
    monkeypatch.setattr(
        policies.repository, "delete_policy_row", lambda *args: deleted.append(args)
    )

    with pytest.raises(HTTPException) as refused:
        policies.delete_policy(make_user(), WORKSPACE, "policy-1")

    assert refused.value.status_code == 403
    assert deleted == []


def test_delete_policy_uses_admin_client_after_the_write_check(monkeypatch):
    admin_client = object()
    calls = []
    recorded = []
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *args: None)
    monkeypatch.setattr(policies, "get_admin_client", lambda: admin_client)
    monkeypatch.setattr(
        policies.repository,
        "get_policy_row",
        lambda client, policy_id, workspace_id: {
            "id": policy_id,
            "workspace_id": workspace_id,
            "name": "Passwords",
            "description": "",
            "labels": [],
            "status": "active",
            "effective_from": None,
            "effective_until": None,
            "version": 1,
            "owner_id": "user-1",
            "created_by": "User",
            "submitted_by": None,
            "submitted_at": None,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        },
    )
    monkeypatch.setattr(
        policies.repository,
        "delete_policy_row",
        lambda client, policy_id, workspace_id: (
            calls.append((client, policy_id, workspace_id)) or True
        ),
    )
    monkeypatch.setattr(
        policies.repository,
        "create_activity_row",
        lambda client, workspace_id, owner_id, policy_id, policy_name, activity_type: (
            recorded.append((client, activity_type, policy_name))
        ),
    )

    policies.delete_policy(make_user(), WORKSPACE, "policy-1")

    assert calls == [(admin_client, "policy-1", WORKSPACE)]
    # The removal is recorded through the admin client, with the deleted policy's name.
    assert recorded == [(admin_client, "removed", "Passwords")]


def test_update_label_requires_a_writer(monkeypatch):
    updated = []
    monkeypatch.setattr(labels, "require_security_admin_or_owner", forbid_writer)
    monkeypatch.setattr(labels.repository, "rename_label_row", lambda *args: updated.append(args))

    with pytest.raises(HTTPException) as refused:
        labels.update_label(make_user(), WORKSPACE, "label-1", "Safety")

    assert refused.value.status_code == 403
    assert updated == []


def test_delete_label_requires_a_writer(monkeypatch):
    deleted = []
    monkeypatch.setattr(labels, "require_security_admin_or_owner", forbid_writer)
    monkeypatch.setattr(labels.repository, "delete_label_row", lambda *args: deleted.append(args))

    with pytest.raises(HTTPException) as refused:
        labels.delete_label(make_user(), WORKSPACE, "label-1")

    assert refused.value.status_code == 403
    assert deleted == []


def test_create_label_requires_a_writer_but_list_stays_readable(monkeypatch):
    row = {
        "id": "label-1",
        "workspace_id": WORKSPACE,
        "name": "Security",
        "color": "rose",
        "description": "",
        "owner_id": "user-1",
        "created_by": "User",
        "created_at": "2026-01-01T00:00:00Z",
    }
    monkeypatch.setattr(labels, "require_security_admin_or_owner", forbid_writer)
    monkeypatch.setattr(labels, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(labels, "get_admin_client", object)
    monkeypatch.setattr(labels.repository, "list_label_rows", lambda *args: [row])
    monkeypatch.setattr(labels.repository, "create_label_row", lambda *args: row)

    # Every active member reads labels; only writers may create them.
    assert [item["name"] for item in labels.list_labels(make_user(), WORKSPACE)] == ["Security"]
    with pytest.raises(HTTPException) as refused:
        labels.create_label(make_user(), WORKSPACE, "Security")
    assert refused.value.status_code == 403
