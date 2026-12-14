"""Join codes, identifiers and the owner-protection rule."""

import pytest
from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.services import workspace_members as members

CODE = "PD-AAAA-BBBB-CCCC-DDDD-EEEE-0123"


@pytest.mark.parametrize(
    "typed", [CODE, CODE.lower(), f"  {CODE} ", CODE.replace("-", ""), CODE.replace("-", " ")]
)
def test_a_join_code_is_matched_however_it_is_typed(typed):
    assert members._hash_code(typed) == members._hash_code(CODE) != ""


@pytest.mark.parametrize(
    "typed", ["", "PD", CODE[:-1], CODE + "A", CODE.replace("PD", "XX"), CODE.replace("A", "G")]
)
def test_a_malformed_join_code_matches_nothing(typed):
    assert members._hash_code(typed) == ""


def test_a_revealed_code_needs_the_same_key(settings_env):
    settings_env(join_code_encryption_key="one")
    ciphertext = members._join_code_cipher().encrypt(CODE.encode())
    assert members._join_code_cipher().decrypt(ciphertext).decode() == CODE

    settings_env(join_code_encryption_key="two")
    with pytest.raises(InvalidToken):
        members._join_code_cipher().decrypt(ciphertext)


def test_without_any_secret_codes_cannot_be_encrypted():
    with pytest.raises(HTTPException) as refused:
        members._join_code_cipher()

    assert refused.value.status_code == 503


@pytest.mark.parametrize(
    "value", [None, "", "abc", "1" * 36, "00000000-0000-0000-0000-000000000000; drop"]
)
def test_identifiers_must_be_uuids(value):
    with pytest.raises(HTTPException) as refused:
        members._uuid(value, "bad")

    assert refused.value.status_code == 400


@pytest.mark.parametrize(
    "target",
    [
        {"id": "m1", "role": "owner", "status": "active"},
        {"id": "m2", "role": "owner", "status": "disabled"},
    ],
)
def test_the_owner_role_cannot_be_changed_directly(target):
    with pytest.raises(HTTPException) as refused:
        members._refuse_owner_role_change(target)

    assert (refused.value.status_code, refused.value.detail) == (
        409,
        members.OWNER_REQUIRED,
    )


@pytest.mark.parametrize(
    "target",
    [
        {"id": "m3", "role": "security_admin", "status": "active"},
        {"id": "m4", "role": "reviewer", "status": "active"},
    ],
)
def test_other_roles_can_be_changed_directly(target):
    members._refuse_owner_role_change(target)


class RecordingQuery:
    def __init__(self, table_name: str, calls: list[tuple[str, str, tuple]]):
        self.table_name = table_name
        self.calls = calls

    def select(self, *args, **kwargs):
        return self

    def eq(self, column: str, value):
        self.calls.append((self.table_name, "eq", (column, value)))
        return self

    def ilike(self, column: str, value):
        self.calls.append((self.table_name, "ilike", (column, value)))
        return self

    def in_(self, *args, **kwargs):
        return self

    def order(self, *args, **kwargs):
        return self

    def limit(self, *args, **kwargs):
        return self

    def execute(self):
        return type("Response", (), {"data": []})()


class RecordingAdmin:
    def __init__(self):
        self.calls: list[tuple[str, str, tuple]] = []

    def table(self, name: str):
        return RecordingQuery(name, self.calls)


@pytest.mark.parametrize(
    ("raw_email", "expected"),
    [
        ("Alice.Smith@Example.COM", "alice.smith@example.com"),
        ("jane_doe@example.com", "jane_doe@example.com"),
        ("%@example.com", "%@example.com"),
    ],
)
def test_resolve_user_workspaces_matches_email_with_exact_lowercase_equality(raw_email, expected):
    admin = RecordingAdmin()
    user = type("User", (), {"id": "user-1", "email": raw_email, "name": "Alice"})()

    assert members._resolve_user_workspaces(admin, user) == []

    ilike_calls = [call for call in admin.calls if call[1] == "ilike"]
    email_eq_calls = [call for call in admin.calls if call[1] == "eq" and call[2][0] == "email"]
    assert ilike_calls == []
    assert email_eq_calls == [
        ("workspace_memberships", "eq", ("email", expected)),
    ]


def test_resolve_user_workspaces_skips_email_lookups_when_email_is_empty():
    admin = RecordingAdmin()
    user = type("User", (), {"id": "user-1", "email": "   ", "name": "Alice"})()

    assert members._resolve_user_workspaces(admin, user) == []

    email_calls = [call for call in admin.calls if call[2][0] == "email"]
    assert email_calls == []


def test_owner_protection_database_error_becomes_conflict():
    def fail():
        raise APIError({"code": "23514", "message": members.OWNER_REQUIRED})

    with pytest.raises(HTTPException) as refused:
        members._execute_membership_write(fail)

    assert refused.value.status_code == 409
    assert refused.value.detail == members.OWNER_REQUIRED


def test_other_database_errors_are_not_swallowed():
    def fail():
        raise APIError({"code": "23505", "message": "some other error"})

    with pytest.raises(APIError):
        members._execute_membership_write(fail)


def test_default_index_conflict_retries_with_is_default_false():
    attempts = []

    class FakeQuery:
        def __init__(self, values):
            self.values = values

        def eq(self, *args):
            return self

        def select(self, *args):
            return self

        def maybe_single(self):
            return self

        def execute(self):
            attempts.append(dict(self.values))
            if self.values.get("is_default"):
                raise APIError(
                    {
                        "code": "23505",
                        "message": f'duplicate key value violates unique constraint "{members.ONE_DEFAULT_INDEX}"',
                    }
                )
            return type("Resp", (), {"data": {"id": "m1", "status": "active", "user_id": "u1"}})()

    class FakeAdmin:
        def table(self, name):
            return self

        def update(self, values):
            return FakeQuery(values)

    result = members._update_membership_status(
        FakeAdmin(), "w1", "m1", {"status": "active", "is_default": True}
    )

    assert result == {"id": "m1", "status": "active", "user_id": "u1"}
    assert [row["is_default"] for row in attempts] == [True, False]


def test_create_workspace_default_race_returns_409_and_cleans_up_workspace():
    deleted_workspaces: list[str] = []

    class RaceQuery:
        def __init__(self, table: str) -> None:
            self.table = table
            self.mode = "select"
            self.eqs: dict[str, object] = {}

        def select(self, *_args):
            return self

        def insert(self, _values):
            self.mode = "insert"
            return self

        def delete(self):
            self.mode = "delete"
            return self

        def eq(self, column: str, value):
            self.eqs[column] = value
            return self

        def single(self):
            return self

        def execute(self):
            if self.table == "workspaces" and self.mode == "insert":
                return type("Response", (), {"data": {"id": "ws-orphan", "name": "First"}})()
            if self.table == "workspaces" and self.mode == "delete":
                deleted_workspaces.append(str(self.eqs.get("id")))
                return type("Response", (), {"data": []})()
            if self.table == "workspace_memberships" and self.mode == "insert":
                raise APIError(
                    {"code": "23505", "message": "workspace_memberships_one_default_per_user_idx"}
                )
            return type("Response", (), {"data": []})()

    class RaceAdmin:
        def table(self, name: str):
            return RaceQuery(name)

    user = type("User", (), {"id": "user-1", "email": "alice@example.com", "name": "Alice"})()
    with pytest.raises(HTTPException) as err:
        members._create_workspace(RaceAdmin(), user, "First")

    assert err.value.status_code == 409
    assert deleted_workspaces == ["ws-orphan"]


def test_join_workspace_duplicate_race_returns_409():
    from datetime import UTC, datetime, timedelta

    state = {"inserted": False}
    future = (datetime.now(UTC) + timedelta(days=1)).isoformat()

    class RaceQuery:
        def __init__(self, table: str) -> None:
            self.table = table
            self.mode = "select"
            self.eqs: dict[str, object] = {}

        def select(self, *_args):
            return self

        def insert(self, _values):
            self.mode = "insert"
            return self

        def eq(self, column: str, value):
            self.eqs[column] = value
            return self

        def maybe_single(self):
            return self

        def execute(self):
            if self.table == "workspace_join_codes":
                return type(
                    "Response",
                    (),
                    {
                        "data": {
                            "id": "jc-1",
                            "workspace_id": "ws-1",
                            "expires_at": future,
                            "revoked_at": None,
                        }
                    },
                )()
            if self.table == "workspace_memberships" and self.mode == "insert":
                state["inserted"] = True
                raise APIError({"code": "23505", "message": "workspace_memberships_user_unique"})
            if (
                self.table == "workspace_memberships"
                and state["inserted"]
                and self.eqs.get("workspace_id") == "ws-1"
                and self.eqs.get("user_id") == "user-1"
            ):
                return type("Response", (), {"data": {"id": "m-1", "status": "active"}})()
            return type("Response", (), {"data": None if "workspace_id" in self.eqs else []})()

    class RaceAdmin:
        def table(self, name: str):
            return RaceQuery(name)

    user = type("User", (), {"id": "user-1", "email": "alice@example.com", "name": "Alice"})()
    with pytest.raises(HTTPException) as err:
        members._join_workspace(RaceAdmin(), user, "PD-1111-2222-3333-4444-5555-6666")

    assert err.value.status_code == 409
