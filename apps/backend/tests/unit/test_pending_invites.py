"""Pending invitations: the row an admin's invite writes, and what the invited account may do with it."""

import pytest
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.core.picture_links import avatar_link, banner_link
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


class OneDefaultConflictTable(MembershipTable):
    """The first acceptance update collides with the one-default index, like a
    workspace created while the invitation was being accepted."""

    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self.conflicted = False

    def execute(self):
        if self.mode == "update" and not self.conflicted:
            self.conflicted = True
            raise api_error(
                f'duplicate key value violates unique constraint "{members.ONE_DEFAULT_INDEX}"'
            )
        return super().execute()


def test_accepting_activates_the_invitation_and_takes_the_default_slot():
    table = MembershipTable(accepted={"id": INVITE_ID, "workspace_id": "w-1"})

    result = members._accept_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert result == {"success": True, "workspaceId": "w-1"}
    assert table.updates[0]["status"] == "active"
    assert table.updates[0]["is_default"] is True


def test_accepting_leaves_the_default_flag_alone_when_another_workspace_holds_it():
    table = MembershipTable(default_exists=True, accepted={"id": INVITE_ID, "workspace_id": "w-1"})

    members._accept_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert table.updates[0]["status"] == "active"
    assert "is_default" not in table.updates[0]


def test_accepting_retries_without_the_default_flag_when_another_membership_takes_it():
    table = OneDefaultConflictTable(accepted={"id": INVITE_ID, "workspace_id": "w-1"})

    result = members._accept_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert result == {"success": True, "workspaceId": "w-1"}
    assert [row.get("is_default") for row in table.updates] == [True, False]


def test_accepting_an_already_accepted_invitation_conflicts():
    table = MembershipTable(accepted=None, current={"id": INVITE_ID, "status": "active"})

    with pytest.raises(HTTPException) as refused:
        members._accept_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert refused.value.status_code == 409
    assert "already belong" in refused.value.detail


@pytest.mark.parametrize("current", [None, {"id": "m-1", "status": "disabled"}])
def test_accepting_a_cancelled_invitation_is_gone(current):
    table = MembershipTable(accepted=None, current=current)

    with pytest.raises(HTTPException) as refused:
        members._accept_invite(MembershipAdmin(table), make_user("u-1"), INVITE_ID)

    assert refused.value.status_code == 404


@pytest.mark.parametrize("value", [None, "", "not-a-uuid"])
def test_a_malformed_invitation_id_is_refused(value):
    with pytest.raises(HTTPException) as refused:
        members._accept_invite(MembershipAdmin(MembershipTable()), make_user("u-1"), value)

    assert refused.value.status_code == 400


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


class InviteTable:
    """Answers the duplicate check and the invite insert."""

    def __init__(self, duplicate=None):
        self.duplicate = duplicate
        self.inserted: dict | None = None
        self.mode = "select"

    def table(self, name):
        assert name == "workspace_memberships"
        self.mode = "select"
        return self

    def select(self, *args):
        self.mode = self.mode if self.mode == "insert" else "select"
        return self

    def eq(self, *args):
        return self

    def limit(self, *args):
        return self

    def single(self):
        return self

    def insert(self, values):
        self.mode = "insert"
        self.inserted = dict(values)
        return self

    def execute(self):
        if self.mode == "insert":
            return Resp(dict(self.inserted, id="m-1"))
        return Resp([self.duplicate] if self.duplicate else [])


def test_an_invite_writes_a_pending_membership_the_invited_account_must_accept(monkeypatch):
    monkeypatch.setattr(
        members,
        "_find_auth_user",
        lambda email: {
            "id": "u-friend",
            "email": email,
            "email_confirmed_at": "2026-01-01T00:00:00Z",
            "user_metadata": {"full_name": "Friend"},
        },
    )
    admin = MembershipAdmin(InviteTable())

    row = members._invite(admin, "w-1", make_user("u-admin"), "Friend@Example.com")

    assert (row["status"], row["role"], row["user_id"], row["invited_by"]) == (
        "invited",
        "reviewer",
        "u-friend",
        "u-admin",
    )
    assert row["email"] == "friend@example.com"


@pytest.mark.parametrize(
    ("status", "message"),
    [("invited", "pending invitation"), ("active", "belongs to the workspace")],
)
def test_a_duplicate_email_conflicts_with_a_message_for_its_state(status, message):
    admin = MembershipAdmin(InviteTable(duplicate={"id": "m-1", "status": status}))

    with pytest.raises(HTTPException) as refused:
        members._invite(admin, "w-1", make_user("u-admin"), "friend@example.com")

    assert refused.value.status_code == 409
    assert message in refused.value.detail


class ListAdmin:
    """Answers the three listing queries, by table and call order."""

    def __init__(self, invites, workspaces, inviters, profiles=()):
        self.profiles = list(profiles)
        self.invites = invites
        self.workspaces = workspaces
        self.inviters = inviters
        self.membership_selects = 0

    def table(self, name):
        self.current = name
        if name == "workspace_memberships":
            self.membership_selects += 1
        return self

    def select(self, *args):
        return self

    def eq(self, *args):
        return self

    def in_(self, *args):
        return self

    def order(self, *args):
        return self

    def execute(self):
        if self.current == "workspaces":
            return Resp(self.workspaces)
        if self.current == "profiles":
            return Resp(self.profiles)
        if self.membership_selects == 1:
            return Resp(self.invites)
        return Resp(self.inviters)


def test_listing_invites_shows_the_workspace_and_who_sent_it():
    admin = ListAdmin(
        invites=[
            {
                "id": "m-1",
                "workspace_id": "w-1",
                "invited_by": "u-admin",
                "created_at": "2026-01-01T00:00:00+00:00",
            }
        ],
        workspaces=[{"id": "w-1", "name": "Team", "banner_url": "workspace-banners/w-1/team.png"}],
        inviters=[{"workspace_id": "w-1", "user_id": "u-admin", "display_name": "Alex Admin"}],
        profiles=[{"id": "u-admin", "avatar_url": "avatars/u-admin/alex.png"}],
    )

    listed = members._list_invites(admin, make_user("u-1"))

    assert listed == [
        {
            "inviteId": "m-1",
            "workspaceId": "w-1",
            "workspaceName": "Team",
            "workspaceBannerUrl": banner_link("w-1", "workspace-banners/w-1/team.png"),
            "workspaceBannerIconUrl": None,
            "workspaceBannerPlaceholder": None,
            "invitedBy": "Alex Admin",
            "invitedByAvatarUrl": avatar_link("u-admin", "avatars/u-admin/alex.png"),
            "invitedAt": "2026-01-01T00:00:00+00:00",
        }
    ]


def test_listing_invites_without_an_inviter_or_name_falls_back():
    admin = ListAdmin(
        invites=[{"id": "m-1", "workspace_id": "w-1", "invited_by": None, "created_at": "t"}],
        workspaces=[],
        inviters=[],
    )

    listed = members._list_invites(admin, make_user("u-1"))

    assert listed[0]["workspaceName"] == "Workspace"
    assert listed[0]["invitedBy"] == ""
    assert listed[0]["invitedByAvatarUrl"] is None
    assert listed[0]["workspaceBannerUrl"] is None


def test_listing_without_pending_invites_skips_the_extra_queries():
    admin = ListAdmin(invites=[], workspaces=[], inviters=[])

    assert members._list_invites(admin, make_user("u-1")) == []

    assert admin.membership_selects == 1  # only the invite rows were asked for
