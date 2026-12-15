"""Server-wide update endpoints require server-level admin access, not just any throwaway workspace."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from policydesk_api.services import updates
from tests.unit.conftest import make_user


def _local_request() -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/v1/updates",
        "headers": [(b"host", b"localhost:8000"), (b"origin", b"http://localhost:5173")],
        "client": ("127.0.0.1", 12345),
    }
    return Request(scope)


class FakeTable:
    def __init__(self, rows: list[dict]) -> None:
        self._rows = list(rows)
        self._limit: int | None = None
        self._orders: list[tuple[str, bool]] = []

    def select(self, *_args):
        return self

    def eq(self, column: str, value):
        self._rows = [row for row in self._rows if row.get(column) == value]
        return self

    def order(self, column: str, desc: bool = False):
        self._orders.append((column, desc))
        return self

    def limit(self, count: int):
        self._limit = count
        return self

    def maybe_single(self):
        return self

    def execute(self):
        rows = list(self._rows)
        for column, desc in reversed(self._orders):
            rows.sort(key=lambda row: row.get(column, ""), reverse=desc)
        if self._limit is not None:
            rows = rows[: self._limit]
        return SimpleNamespace(data=rows)


class FakeAdmin:
    def __init__(self, workspaces: list[dict], memberships: list[dict]) -> None:
        self._tables = {"workspaces": workspaces, "workspace_memberships": memberships}

    def table(self, name: str) -> FakeTable:
        return FakeTable(self._tables.get(name, []))


def test_throwaway_workspace_writer_cannot_access_updates_info_or_start(monkeypatch, settings_env):
    settings_env(update_dir="", update_check="false")
    primary = {"id": "ws-primary", "created_at": "2026-01-01T00:00:00Z"}
    throwaway = {"id": "ws-throwaway", "created_at": "2026-01-02T00:00:00Z"}
    memberships = [
        {"workspace_id": "ws-primary", "user_id": "admin-1", "role": "owner", "status": "active"},
        {
            "workspace_id": "ws-primary",
            "user_id": "member-1",
            "role": "reviewer",
            "status": "active",
        },
        {
            "workspace_id": "ws-throwaway",
            "user_id": "member-1",
            "role": "security_admin",
            "status": "active",
        },
    ]
    fake_admin = FakeAdmin([throwaway, primary], memberships)
    monkeypatch.setattr(updates, "require_security_admin_or_owner", lambda *args: None)
    monkeypatch.setattr(updates, "get_admin_client", lambda: fake_admin, raising=False)
    monkeypatch.setattr(
        updates,
        "is_active_owner",
        lambda _client, ws_id, user_id: any(
            m["workspace_id"] == ws_id
            and m["user_id"] == user_id
            and m["role"] == "owner"
            and m["status"] == "active"
            for m in memberships
        ),
        raising=False,
    )

    member = make_user("member-1")
    with pytest.raises(HTTPException) as info_err:
        updates.get_info(member, "ws-throwaway", _local_request())
    assert info_err.value.status_code == 403

    with pytest.raises(HTTPException) as start_err:
        updates.start(member, "ws-throwaway", "v1.0.0", _local_request())
    assert start_err.value.status_code == 403

    # The founding workspace's owner still passes.
    admin = make_user("admin-1")
    result = updates.get_info(admin, "ws-primary", _local_request())
    assert result["enabled"] is False


def test_configured_update_admin_emails_override_primary_workspace(monkeypatch, settings_env):
    settings_env(
        update_dir="",
        update_check="false",
        update_admin_emails='["ops-1@example.com"]',
    )
    monkeypatch.setattr(updates, "require_security_admin_or_owner", lambda *args: None)

    ops = make_user("ops-1")
    other = make_user("other-1")

    assert updates.get_info(ops, "ws-any", _local_request())["enabled"] is False
    with pytest.raises(HTTPException) as err:
        updates.get_info(other, "ws-any", _local_request())
    assert err.value.status_code == 403
