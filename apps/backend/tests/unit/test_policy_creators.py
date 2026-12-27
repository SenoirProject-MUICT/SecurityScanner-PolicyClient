"""Current workspace role and display name enrichment for policy authors."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from policydesk_api.core.picture_links import avatar_link
from policydesk_api.services import policies


class Resp:
    def __init__(self, data):
        self.data = data


class FakeQuery:
    def __init__(self, admin, table_name):
        self.admin = admin
        self.table_name = table_name
        self.select_cols = None
        self.eq_filters: list[tuple[str, object]] = []
        self.in_filters: list[tuple[str, list[str]]] = []

    def select(self, columns):
        self.select_cols = columns
        return self

    def eq(self, column, value):
        self.eq_filters.append((column, value))
        return self

    def in_(self, column, values):
        self.in_filters.append((column, list(values)))
        return self

    def execute(self):
        record = {
            "table": self.table_name,
            "select": self.select_cols,
            "eq": list(self.eq_filters),
            "in": list(self.in_filters),
        }
        self.admin.queries.append(record)
        if self.table_name == "profiles" and self.admin.profile_error:
            raise self.admin.profile_error
        rows = self.admin.tables.get(self.table_name, [])
        filtered = []
        for row in rows:
            if any(row.get(col) != val for col, val in self.eq_filters if col in row):
                continue
            if any(row.get(col) not in vals for col, vals in self.in_filters):
                continue
            filtered.append(row)
        return Resp(filtered)


class FakeAdmin:
    def __init__(self, memberships=(), profiles=(), *, profile_error=None):
        self.tables = {
            "workspace_memberships": list(memberships),
            "profiles": list(profiles),
        }
        self.profile_error = profile_error
        self.queries: list[dict] = []

    def table(self, name):
        return FakeQuery(self, name)


def _policy(policy_id, owner_id, created_by="Stored Name"):
    return {
        "id": policy_id,
        "workspaceId": "ws-1",
        "ownerId": owner_id,
        "createdBy": created_by,
    }


@pytest.mark.parametrize("role", ["owner", "security_admin", "reviewer"])
def test_active_member_gets_current_role_and_profile_name(role):
    from policydesk_api.services import creators

    admin = FakeAdmin(
        memberships=[
            {"user_id": "u1", "workspace_id": "ws-1", "status": "active", "role": role},
        ],
        profiles=[{"id": "u1", "display_name": "Updated Name"}],
    )
    rows = [_policy("p1", "u1", "Old Snapshot")]

    creators.add_creator_details(admin, "ws-1", rows)

    assert rows[0]["createdByRole"] == role
    assert rows[0]["createdByName"] == "Updated Name"
    assert rows[0]["createdBy"] == "Old Snapshot"


def test_former_disabled_invited_and_wrong_workspace_authors_keep_stored_name_and_null_role():
    from policydesk_api.services import creators

    admin = FakeAdmin(
        memberships=[
            {"user_id": "u-active", "workspace_id": "ws-1", "status": "active", "role": "reviewer"},
            {
                "user_id": "u-disabled",
                "workspace_id": "ws-1",
                "status": "disabled",
                "role": "owner",
            },
            {
                "user_id": "u-invited",
                "workspace_id": "ws-1",
                "status": "invited",
                "role": "security_admin",
            },
            {"user_id": "u-other-ws", "workspace_id": "ws-2", "status": "active", "role": "owner"},
        ],
        profiles=[
            {"id": "u-active", "display_name": "Current Active"},
            {"id": "u-disabled", "display_name": "Renamed Elsewhere"},
            {"id": "u-invited", "display_name": "Invited Rename"},
            {"id": "u-other-ws", "display_name": "Other Workspace Rename"},
            {"id": "u-removed", "display_name": "Removed Rename"},
        ],
    )
    rows = [
        _policy("p1", "u-active", "Old Active"),
        _policy("p2", "u-disabled", "Disabled Stored"),
        _policy("p3", "u-invited", "Invited Stored"),
        _policy("p4", "u-other-ws", "Other WS Stored"),
        _policy("p5", "u-removed", "Removed Stored"),
        _policy("p6", "", "Empty Owner Stored"),
        _policy("p7", None, "Null Owner Stored"),
    ]

    creators.add_creator_details(admin, "ws-1", rows)

    assert [(r["id"], r["createdByRole"], r["createdByName"]) for r in rows] == [
        ("p1", "reviewer", "Current Active"),
        ("p2", None, "Disabled Stored"),
        ("p3", None, "Invited Stored"),
        ("p4", None, "Other WS Stored"),
        ("p5", None, "Removed Stored"),
        ("p6", None, "Empty Owner Stored"),
        ("p7", None, "Null Owner Stored"),
    ]
    # Exact workspace/status filters on membership query, and profile query asks ONLY active IDs.
    membership_q, profile_q = admin.queries
    assert membership_q["table"] == "workspace_memberships"
    assert membership_q["select"] == "user_id,role"
    assert ("workspace_id", "ws-1") in membership_q["eq"]
    assert ("status", "active") in membership_q["eq"]
    assert membership_q["in"] == [
        ("user_id", ["u-active", "u-disabled", "u-invited", "u-other-ws", "u-removed"])
    ]
    assert profile_q["table"] == "profiles"
    assert profile_q["select"] == "id,display_name"
    assert profile_q["in"] == [("id", ["u-active"])]


def test_missing_or_blank_profile_name_falls_back_to_stored_name():
    from policydesk_api.services import creators

    admin = FakeAdmin(
        memberships=[
            {"user_id": "u-missing", "workspace_id": "ws-1", "status": "active", "role": "owner"},
            {
                "user_id": "u-null",
                "workspace_id": "ws-1",
                "status": "active",
                "role": "security_admin",
            },
            {"user_id": "u-blank", "workspace_id": "ws-1", "status": "active", "role": "reviewer"},
        ],
        profiles=[
            {"id": "u-null", "display_name": None},
            {"id": "u-blank", "display_name": "   "},
        ],
    )
    rows = [
        _policy("p1", "u-missing", "Missing Fallback"),
        _policy("p2", "u-null", "Null Fallback"),
        _policy("p3", "u-blank", "Blank Fallback"),
    ]

    creators.add_creator_details(admin, "ws-1", rows)

    assert [(r["createdByRole"], r["createdByName"]) for r in rows] == [
        ("owner", "Missing Fallback"),
        ("security_admin", "Null Fallback"),
        ("reviewer", "Blank Fallback"),
    ]


def test_skips_profile_query_when_no_creators_are_active():
    from policydesk_api.services import creators

    admin = FakeAdmin(memberships=[], profiles=[{"id": "u1", "display_name": "Former"}])
    rows = [_policy("p1", "u1", "Stored")]

    creators.add_creator_details(admin, "ws-1", rows)

    assert len(admin.queries) == 1
    assert admin.queries[0]["table"] == "workspace_memberships"
    assert rows[0]["createdByRole"] is None
    assert rows[0]["createdByName"] == "Stored"


def test_skips_all_queries_when_list_is_empty_or_has_no_owner_ids():
    from policydesk_api.services import creators

    admin = FakeAdmin()
    assert creators.add_creator_details(admin, "ws-1", []) == []
    assert admin.queries == []

    rows = [_policy("p1", "", "Anon"), _policy("p2", None, "")]
    creators.add_creator_details(admin, "ws-1", rows)
    assert admin.queries == []
    assert [(r["createdByRole"], r["createdByName"]) for r in rows] == [(None, "Anon"), (None, "")]


def test_batches_multiple_policies_per_author_into_single_membership_and_profile_query():
    from policydesk_api.services import creators

    admin = FakeAdmin(
        memberships=[
            {"user_id": "u1", "workspace_id": "ws-1", "status": "active", "role": "owner"},
            {"user_id": "u2", "workspace_id": "ws-1", "status": "active", "role": "security_admin"},
        ],
        profiles=[
            {"id": "u1", "display_name": "Ada Current"},
            {"id": "u2", "display_name": "Bo Current"},
        ],
    )
    rows = [
        _policy("p1", "u1", "Ada Old"),
        _policy("p2", "u1", "Ada Older"),
        _policy("p3", "u2", "Bo Old"),
        _policy("p4", "u3", "Former Author"),
    ]

    creators.add_creator_details(admin, "ws-1", rows)

    assert [q["table"] for q in admin.queries] == ["workspace_memberships", "profiles"]
    assert admin.queries[0]["in"] == [("user_id", ["u1", "u2", "u3"])]
    assert admin.queries[1]["in"] == [("id", ["u1", "u2"])]
    assert [r["createdByName"] for r in rows] == [
        "Ada Current",
        "Ada Current",
        "Bo Current",
        "Former Author",
    ]


def test_profile_lookup_failure_keeps_role_and_falls_back_to_stored_name():
    from policydesk_api.services import creators

    admin = FakeAdmin(
        memberships=[
            {"user_id": "u1", "workspace_id": "ws-1", "status": "active", "role": "owner"},
        ],
        profile_error=RuntimeError("column display_name does not exist"),
    )
    rows = [_policy("p1", "u1", "Stored Fallback")]

    creators.add_creator_details(admin, "ws-1", rows)

    assert rows[0]["createdByRole"] == "owner"
    assert rows[0]["createdByName"] == "Stored Fallback"


def test_unknown_role_is_treated_as_former_author():
    from policydesk_api.services import creators

    admin = FakeAdmin(
        memberships=[
            {"user_id": "u1", "workspace_id": "ws-1", "status": "active", "role": "legacy_role"},
        ],
        profiles=[{"id": "u1", "display_name": "Renamed"}],
    )
    rows = [_policy("p1", "u1", "Stored")]

    creators.add_creator_details(admin, "ws-1", rows)

    assert rows[0]["createdByRole"] is None
    assert rows[0]["createdByName"] == "Stored"


def test_list_policies_enriches_avatar_role_and_name_without_changing_map_policy(monkeypatch):
    admin = FakeAdmin(
        memberships=[
            {"user_id": "u1", "workspace_id": "ws-1", "status": "active", "role": "security_admin"},
        ],
        profiles=[
            {"id": "u1", "avatar_url": "avatars/u1/u1.png", "display_name": "Ada Current"},
        ],
    )
    monkeypatch.setattr(policies, "require_reviewer_or_above", MagicMock())
    monkeypatch.setattr(policies, "get_admin_client", lambda: admin)
    raw_row = {
        "id": "p1",
        "workspace_id": "ws-1",
        "name": "TLS Required",
        "status": "active",
        "owner_id": "u1",
        "created_by": "Ada Old",
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-02T00:00:00Z",
    }
    monkeypatch.setattr(policies.repository, "list_policy_rows", lambda *_: [raw_row])
    monkeypatch.setattr(
        policies.policy_reading.reading_repo, "list_my_confirmation_rows", lambda *_: []
    )
    user = SimpleNamespace(id="me", supabase=MagicMock())

    # _map_policy stays untouched for PR #129 compatibility and external endpoint stability.
    mapped = policies._map_policy(raw_row)
    assert "createdByRole" not in mapped
    assert "createdByName" not in mapped
    assert "createdByAvatarUrl" not in mapped

    [policy] = policies.list_policies(user, "ws-1")

    assert policy["createdBy"] == "Ada Old"
    assert policy["createdByAvatarUrl"] == avatar_link("u1", "avatars/u1/u1.png")
    assert policy["createdByRole"] == "security_admin"
    assert policy["createdByName"] == "Ada Current"
    # Existing avatar helper still reads only id,avatar_url.
    assert admin.queries[0] == {
        "table": "profiles",
        "select": "id,avatar_url",
        "eq": [],
        "in": [("id", ["u1"])],
    }


def test_chunks_large_creator_id_lists_into_bounded_batches():
    from policydesk_api.services import creators

    user_ids = [f"u-{index:04d}" for index in range(205)]
    admin = FakeAdmin(
        memberships=[
            {"user_id": uid, "workspace_id": "ws-1", "status": "active", "role": "reviewer"}
            for uid in user_ids
        ],
        profiles=[{"id": uid, "display_name": f"Name {uid}"} for uid in user_ids],
    )
    rows = [_policy(f"p-{index:04d}", uid, f"Old {uid}") for index, uid in enumerate(user_ids)]

    creators.add_creator_details(admin, "ws-1", rows)

    membership_batches = [
        q["in"][0][1] for q in admin.queries if q["table"] == "workspace_memberships"
    ]
    profile_batches = [q["in"][0][1] for q in admin.queries if q["table"] == "profiles"]
    assert [len(batch) for batch in membership_batches] == [100, 100, 5]
    assert [len(batch) for batch in profile_batches] == [100, 100, 5]
    assert [uid for batch in membership_batches for uid in batch] == user_ids
    assert [uid for batch in profile_batches for uid in batch] == user_ids
    assert all(row["createdByRole"] == "reviewer" for row in rows)
    assert [row["createdByName"] for row in rows] == [f"Name {uid}" for uid in user_ids]
