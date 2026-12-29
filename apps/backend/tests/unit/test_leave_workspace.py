"""Leaving a workspace, and the extra fields on the workspace list."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from policydesk_api.schemas.workspace import WorkspaceAction
from policydesk_api.services import workspace_members as members
from tests.unit.conftest import make_user

WORKSPACE = "11111111-1111-1111-1111-111111111111"
OTHER = "22222222-2222-2222-2222-222222222222"


class FakeQuery:
    def __init__(self, db, table):
        self.db, self.table, self.op, self.single, self.filters = db, table, "select", False, {}

    values = None

    def select(self, *_args, **_kwargs):
        return self

    def delete(self):
        self.op = "delete"
        return self

    def update(self, values):
        self.op, self.values = "update", values
        return self

    def maybe_single(self):
        self.single = True
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def __getattr__(self, name):  # in_, order, limit, neq ...
        return lambda *args, **kwargs: self

    def execute(self):
        if self.op != "select":
            self.db.writes.append((self.table, self.op, dict(self.filters), self.values))
            return SimpleNamespace(data=[], count=0)
        rows = self.db.rows.get(self.table, [])
        for column, value in self.filters.items():
            rows = [row for row in rows if row.get(column, value) == value]
        if self.single:
            return SimpleNamespace(data=rows[0] if rows else None, count=len(rows))
        return SimpleNamespace(data=rows, count=len(rows))


class FakeDb:
    def __init__(self, **rows):
        self.rows, self.writes = rows, []

    def table(self, name):
        return FakeQuery(self, name)

    def rpc(self, name, params=None):
        assert name == "is_workspace_active"
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=True))


def leave(monkeypatch, db, user_id="user-1"):
    monkeypatch.setattr(members, "get_admin_client", lambda: db)
    payload = WorkspaceAction(action="leave-workspace", workspace_id=WORKSPACE)
    return members.execute_workspace_member_action(payload, make_user(user_id))


def membership(role, user_id="user-1", status="active", is_default=False):
    return {
        "id": f"m-{user_id}",
        "workspace_id": WORKSPACE,
        "user_id": user_id,
        "role": role,
        "status": status,
        "is_default": is_default,
        "created_at": "2026-01-01T00:00:00+00:00",
    }


@pytest.mark.parametrize("role", ["security_admin", "reviewer"])
def test_a_non_owner_leaves_and_only_their_own_membership_is_removed(monkeypatch, role):
    db = FakeDb(workspace_memberships=[membership(role)])

    assert leave(monkeypatch, db) == {"success": True}

    assert db.writes == [
        (
            "workspace_memberships",
            "delete",
            {"id": "m-user-1", "workspace_id": WORKSPACE, "user_id": "user-1"},
            None,
        )
    ]


def test_the_owner_cannot_leave_and_nothing_is_written(monkeypatch):
    db = FakeDb(workspace_memberships=[membership("owner")])

    with pytest.raises(HTTPException) as refused:
        leave(monkeypatch, db)

    assert (refused.value.status_code, refused.value.detail) == (409, members.OWNER_CANNOT_LEAVE)
    assert db.writes == []


@pytest.mark.parametrize("status", ["disabled", "invited"])
def test_someone_not_active_in_the_workspace_cannot_leave_it(monkeypatch, status):
    db = FakeDb(workspace_memberships=[membership("reviewer", status=status)])

    with pytest.raises(HTTPException) as refused:
        leave(monkeypatch, db)

    assert refused.value.status_code == 403
    assert db.writes == []


def test_a_stranger_cannot_leave(monkeypatch):
    db = FakeDb(workspace_memberships=[membership("reviewer", user_id="someone-else")])

    with pytest.raises(HTTPException) as refused:
        leave(monkeypatch, db)

    assert refused.value.status_code == 403
    assert db.writes == []


def test_leaving_the_default_workspace_makes_another_one_the_default(monkeypatch):
    other = {**membership("reviewer"), "id": "m-other", "workspace_id": OTHER}
    db = FakeDb(
        workspace_memberships=[membership("reviewer", is_default=True), other],
        workspaces=[
            {"id": WORKSPACE, "lifecycle_state": "active", "deleted_at": None},
            {"id": OTHER, "lifecycle_state": "active", "deleted_at": None},
        ],
    )

    leave(monkeypatch, db)

    assert db.writes[0][1] == "delete"
    assert db.writes[1][:2] == ("workspace_memberships", "update")
    assert db.writes[1][3]["is_default"] is True


@pytest.mark.parametrize(
    ("role", "can_leave"), [("owner", False), ("security_admin", True), ("reviewer", True)]
)
def test_the_list_says_who_can_leave_and_adds_counts_and_last_activity(
    monkeypatch, role, can_leave
):
    db = FakeDb(
        workspace_memberships=[
            {**membership(role, is_default=True)},
            {**membership("reviewer", user_id="user-2"), "created_at": "2026-03-01T00:00:00+00:00"},
        ],
        workspaces=[{"id": WORKSPACE, "name": "Payments", "banner_url": None}],
        policies=[{"workspace_id": WORKSPACE, "updated_at": "2026-02-01T00:00:00+00:00"}],
        policy_activity=[{"workspace_id": WORKSPACE, "occurred_at": "2026-04-01T09:00:00+02:00"}],
    )
    monkeypatch.setattr(members, "get_admin_client", lambda: db)

    result = members.execute_workspace_member_action(
        WorkspaceAction(action="list-workspaces"), make_user("user-1")
    )

    [row] = result["workspaces"]
    assert row["canLeave"] is can_leave
    assert row["memberCount"] == 2
    assert row["policyCount"] == 1
    assert row["lastActivityAt"] == "2026-04-01T09:00:00+02:00"


def test_a_workspace_with_nothing_in_it_has_no_last_activity():
    assert members._latest_timestamp([]) is None
