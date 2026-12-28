"""Other people's profile pictures: the one extra field lists carry next to a name."""

from types import SimpleNamespace
from unittest.mock import MagicMock

from policydesk_api.core.picture_links import avatar_link
from policydesk_api.services import avatars, labels, policies

STORED = "avatars/u1/u1.png"
LINK = avatar_link("u1", STORED)


class Resp:
    def __init__(self, data):
        self.data = data


class ProfilesTable:
    """Answers table("profiles").select(...).in_("id", ids).execute()."""

    def __init__(self, rows=None, error=None):
        self.rows = rows or []
        self.error = error
        self.selected: list[str] = []
        self.asked_ids: list[list[str]] = []

    def table(self, name):
        assert name == "profiles"
        return self

    def select(self, columns):
        self.selected.append(columns)
        return self

    def in_(self, column, ids):
        assert column == "id"
        self.asked_ids.append(list(ids))
        return self

    def execute(self):
        if self.error:
            raise self.error
        return Resp(self.rows)


def test_lookup_returns_only_the_picture_url_for_each_asked_id():
    admin = ProfilesTable([{"id": "u1", "avatar_url": STORED}, {"id": "u2", "avatar_url": None}])

    assert avatars.avatar_urls_by_user(admin, ["u1", "u2", "u3"]) == {"u1": LINK}
    # Only the id and the picture are read: never an email or a name from the profile.
    assert admin.selected == ["id,avatar_url"]
    assert admin.asked_ids == [["u1", "u2", "u3"]]


def test_lookup_skips_the_database_when_nobody_is_asked_for():
    admin = ProfilesTable()

    assert avatars.avatar_urls_by_user(admin, ["", None]) == {}
    assert admin.asked_ids == []


def test_lookup_failure_leaves_lists_working_without_pictures():
    admin = ProfilesTable(error=RuntimeError("profiles table missing"))

    assert avatars.avatar_urls_by_user(admin, ["u1"]) == {}


def test_add_avatar_urls_sets_null_for_people_without_a_picture():
    admin = ProfilesTable([{"id": "u1", "avatar_url": STORED}])
    rows = [{"owner": "u1"}, {"owner": "u2"}, {"owner": ""}]

    avatars.add_avatar_urls(admin, rows, id_key="owner", out_key="pic")

    assert [row["pic"] for row in rows] == [LINK, None, None]


def test_policy_list_carries_the_creators_picture(monkeypatch):
    class PolicyAdmin:
        def __init__(self, profiles, memberships):
            self.profiles = profiles
            self.memberships = memberships
            self.current = ""

        def table(self, name):
            self.current = name
            return self

        def select(self, columns):
            return self

        def eq(self, column, value):
            return self

        def in_(self, column, ids):
            return self

        def execute(self):
            return Resp(self.profiles if self.current == "profiles" else self.memberships)

    admin = PolicyAdmin(
        profiles=[{"id": "u1", "avatar_url": STORED, "display_name": "Ada"}],
        memberships=[{"user_id": "u1", "role": "owner"}],
    )
    monkeypatch.setattr(policies, "require_reviewer_or_above", MagicMock())
    monkeypatch.setattr(policies, "get_admin_client", lambda: admin)
    monkeypatch.setattr(
        policies.repository,
        "list_policy_rows",
        lambda *_: [
            {
                "id": "p1",
                "workspace_id": "ws",
                "name": "Policy",
                "status": "draft",
                "owner_id": "u1",
                "created_by": "Ada",
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:00Z",
            }
        ],
    )
    monkeypatch.setattr(
        policies.policy_reading.reading_repo, "list_my_confirmation_rows", lambda *_: []
    )
    user = SimpleNamespace(id="me", supabase=MagicMock())

    [policy] = policies.list_policies(user, "ws")

    assert policy["createdByAvatarUrl"] == LINK
    assert policy["createdBy"] == "Ada"
    assert policy["createdByRole"] == "owner"
    assert policy["createdByName"] == "Ada"


def test_policy_history_carries_each_actors_picture(monkeypatch):
    admin = ProfilesTable([{"id": "u1", "avatar_url": STORED}])
    monkeypatch.setattr(policies, "require_reviewer_or_above", MagicMock())
    monkeypatch.setattr(policies, "get_admin_client", lambda: admin)
    monkeypatch.setattr(
        policies.repository,
        "list_approval_event_rows",
        lambda *_: [
            {
                "id": "e1",
                "workspace_id": "ws",
                "policy_id": "p1",
                "policy_name": "Policy",
                "policy_version": 1,
                "action": "approved",
                "actor_id": "u1",
                "actor_name": "Ada",
                "occurred_at": "2026-01-01T00:00:00Z",
            }
        ],
    )
    user = SimpleNamespace(id="me", supabase=MagicMock())

    [event] = policies.list_policy_history(user, "ws", "p1")

    assert event["actorAvatarUrl"] == LINK


def test_label_list_carries_the_creators_picture(monkeypatch):
    admin = ProfilesTable([{"id": "u1", "avatar_url": STORED}])
    monkeypatch.setattr(labels, "require_reviewer_or_above", MagicMock())
    monkeypatch.setattr(labels, "get_admin_client", lambda: admin)
    monkeypatch.setattr(
        labels.repository,
        "list_label_rows",
        lambda *_: [
            {
                "id": "l1",
                "workspace_id": "ws",
                "name": "pii",
                "color": "teal",
                "description": "",
                "owner_id": "u1",
                "created_by": "Ada",
                "created_at": "2026-01-01T00:00:00Z",
            }
        ],
    )
    user = SimpleNamespace(id="me", supabase=MagicMock())

    [label] = labels.list_labels(user, "ws")

    assert label["createdByAvatarUrl"] == LINK


class MembersAdmin:
    """Answers the membership check, the member list and the picture lookup."""

    def __init__(self, members, profiles):
        self.members = members
        self.profiles = profiles
        self.current = ""
        self.selected = ""

    def table(self, name):
        self.current = name
        return self

    def select(self, columns):
        self.selected = columns
        return self

    def __getattr__(self, name):
        # eq / order / in_ / maybe_single: the answer does not depend on them.
        return lambda *args, **kwargs: self

    def execute(self):
        if self.current == "profiles":
            return Resp(self.profiles)
        if self.selected == "id,role,status,is_default":
            return Resp({"id": "m0", "role": "owner", "status": "active", "is_default": True})
        return Resp(self.members)


def test_member_list_carries_each_members_picture_and_no_extra_profile_data(monkeypatch):
    from policydesk_api.schemas.workspace import WorkspaceAction
    from policydesk_api.services import email_invites
    from policydesk_api.services import workspace_members as service

    page = {"items": [], "nextCursor": None}
    monkeypatch.setattr(email_invites, "call", lambda *args, **kwargs: page)
    admin = MembersAdmin(
        members=[
            {"id": "m0", "user_id": "u1", "email": "a@x.test", "display_name": "Ada"},
            {"id": "m1", "user_id": "u2", "email": "b@x.test", "display_name": "Bo"},
            {"id": "m2", "user_id": None, "email": "c@x.test", "display_name": "Invited"},
        ],
        profiles=[{"id": "u1", "avatar_url": STORED}],
    )
    monkeypatch.setattr(service, "get_admin_client", lambda: admin)
    payload = WorkspaceAction(
        action="list-members", workspace_id="11111111-1111-1111-1111-111111111111"
    )

    result = service.execute_workspace_member_action(payload, SimpleNamespace(id="u1"))

    assert result["emailInvites"] == page
    assert [member["avatar_url"] for member in result["members"]] == [
        LINK,
        None,
        None,
    ]
    assert set(result["members"][0]) == {"id", "user_id", "email", "display_name", "avatar_url"}
