"""A recipient can still decline a legacy invitation."""

import pytest
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.services import workspace_members as members
from tests.unit.conftest import make_user


class Resp:
    def __init__(self, data):
        self.data = data


INVITE_ID = "11111111-1111-1111-1111-111111111111"


def api_error(message: str) -> APIError:
    return APIError({"code": "23505", "message": message})


class MembershipTable:
    """Answers the workspace_memberships calls an invited account's actions make.

    Each chain starts at table(); select/update/delete record what execute() answers.
    The first select answers the other-default check, later ones the conflict re-read.
    """

    def __init__(
        self, *, default_exists=False, accepted=None, current=None, deleted=None, default_check=True
    ):
        self.default_exists = default_exists
        self.accepted = accepted  # row the acceptance update matched, None for "no longer pending"
        self.current = current  # row the conflict re-read finds
        self.deleted = deleted  # rows a decline removed
        self.default_check = default_check  # _accept_invite checks other defaults first
        self.updates: list[dict] = []
        self.mode = "select"
        self.selects = 0
        self.update_calls = 0

    def table(self, name):
        assert name == "workspace_memberships"
        self.mode = "select"
        return self

    def select(self, *args):
        self.mode = self.mode if self.mode in ("update", "delete") else "select"
        return self

    def eq(self, *args):
        return self

    def neq(self, *args):
        return self

    def limit(self, *args):
        return self

    def order(self, *args):
        return self

    def update(self, values):
        self.mode = "update"
        self.updates.append(dict(values))
        return self

    def delete(self):
        self.mode = "delete"
        return self

    def maybe_single(self):
        return self

    def single(self):
        return self

    def execute(self):
        if self.mode == "select":
            self.selects += 1
            if self.default_check and self.selects == 1:
                return Resp([{"id": "other"}] if self.default_exists else [])
            return Resp(self.current)
        if self.mode == "update":
            self.update_calls += 1
            return Resp(self.accepted)
        return Resp(self.deleted)


class MembershipAdmin:
    def __init__(self, table: MembershipTable):
        self.memberships = table

    def table(self, name):
        return self.memberships.table(name)


def test_declining_removes_the_pending_invitation(monkeypatch):
    workspace_id = "22222222-2222-2222-2222-222222222222"
    table = MembershipTable(
        default_check=False, deleted=[{"id": INVITE_ID, "workspace_id": workspace_id}]
    )
    notified = []
    monkeypatch.setattr(
        members.notifications,
        "notify_workspace",
        lambda *args, **kwargs: notified.append((args, kwargs)),
    )

    assert members._decline_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID) == {
        "success": True
    }
    [(args, kwargs)] = notified
    assert args == (workspace_id, "workspace.invitation_answered")
    assert kwargs["data"]["answer"] == "declined"


def test_declining_an_already_accepted_invitation_conflicts():
    table = MembershipTable(
        default_check=False, deleted=[], current={"id": INVITE_ID, "status": "active"}
    )

    with pytest.raises(HTTPException) as refused:
        members._decline_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert refused.value.status_code == 409


def test_declining_a_cancelled_invitation_is_gone():
    table = MembershipTable(default_check=False, deleted=[], current=None)

    with pytest.raises(HTTPException) as refused:
        members._decline_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert refused.value.status_code == 404
