"""The three-role permission helpers: owner > security admin > reviewer."""

import pytest
from fastapi import HTTPException

from policydesk_api.core import permissions
from policydesk_api.repositories.memberships import get_membership_row

OWNER = {"role": "owner", "status": "active"}
SECURITY_ADMIN = {"role": "security_admin", "status": "active"}
REVIEWER = {"role": "reviewer", "status": "active"}
DISABLED_OWNER = {"role": "owner", "status": "disabled"}
INVITED_SECURITY_ADMIN = {"role": "security_admin", "status": "invited"}


@pytest.fixture
def membership(monkeypatch):
    def use(row):
        monkeypatch.setattr(permissions, "get_membership_row", lambda *args: row)

    return use


@pytest.mark.parametrize(
    ("row", "expected"),
    [
        (OWNER, True),
        (SECURITY_ADMIN, True),
        (REVIEWER, False),
        (DISABLED_OWNER, False),
        (INVITED_SECURITY_ADMIN, False),
        (None, False),
    ],
)
def test_only_an_active_writer_may_write(membership, row, expected):
    membership(row)

    assert permissions.is_active_security_admin_or_owner(None, "w", "u") is expected


@pytest.mark.parametrize("row", [None, DISABLED_OWNER, INVITED_SECURITY_ADMIN])
def test_inactive_or_missing_members_are_refused(membership, row):
    membership(row)

    with pytest.raises(HTTPException) as refused:
        permissions.require_reviewer_or_above(None, "w", "u")

    assert refused.value.status_code == 403


def test_reviewers_pass_the_read_check(membership):
    membership(REVIEWER)

    assert permissions.require_reviewer_or_above(None, "w", "u") == REVIEWER


def test_every_active_member_passes_the_read_check(membership):
    for row in (OWNER, SECURITY_ADMIN, REVIEWER):
        membership(row)
        permissions.require_reviewer_or_above(None, "w", "u")


@pytest.mark.parametrize("row", [REVIEWER, SECURITY_ADMIN])
def test_anyone_but_the_owner_fails_the_owner_check(membership, row):
    membership(row)

    with pytest.raises(HTTPException) as refused:
        permissions.require_owner(None, "w", "u", "Owner only.")

    assert (refused.value.status_code, refused.value.detail) == (403, "Owner only.")


def test_only_the_owner_passes_the_owner_check(membership):
    membership(OWNER)

    assert permissions.require_owner(None, "w", "u", "Owner only.") == OWNER


def test_non_writers_fail_the_write_check_with_the_given_message(membership):
    membership(REVIEWER)

    with pytest.raises(HTTPException) as refused:
        permissions.require_security_admin_or_owner(None, "w", "u", "Writers only.")

    assert (refused.value.status_code, refused.value.detail) == (403, "Writers only.")


def test_inactive_members_fail_the_write_check_as_non_members(membership):
    membership(DISABLED_OWNER)

    with pytest.raises(HTTPException) as refused:
        permissions.require_security_admin_or_owner(None, "w", "u", "Writers only.")

    assert (refused.value.status_code, refused.value.detail) == (403, permissions.NOT_A_MEMBER)


def test_writers_pass_the_write_check(membership):
    for row in (OWNER, SECURITY_ADMIN):
        membership(row)
        permissions.require_security_admin_or_owner(None, "w", "u", "Writers only.")


def test_is_active_owner_only_matches_the_active_owner(membership):
    for row, expected in ((OWNER, True), (SECURITY_ADMIN, False), (DISABLED_OWNER, False)):
        membership(row)
        assert permissions.is_active_owner(None, "w", "u") is expected


class _CountingClient:
    """Stands in for the Supabase client for the any-workspace-owner lookup."""

    def __init__(self, count: int) -> None:
        self._count = count
        self.queries: list[dict] = []

    def table(self, name: str):
        self.queries.append({"table": name})
        return self

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column: str, value):
        self.queries[-1][column] = value
        return self

    def execute(self):
        return type("Rows", (), {"count": self._count})()


def test_require_any_workspace_owner_passes_for_an_owner_somewhere():
    client = _CountingClient(1)

    permissions.require_any_workspace_owner(client, "u", "Owners only.")

    assert client.queries[-1]["table"] == "workspace_memberships"
    assert client.queries[-1]["user_id"] == "u"
    assert client.queries[-1]["role"] == "owner"
    assert client.queries[-1]["status"] == "active"


def test_require_any_workspace_owner_refuses_everyone_else():
    client = _CountingClient(0)

    with pytest.raises(HTTPException) as refused:
        permissions.require_any_workspace_owner(client, "u", "Owners only.")

    assert (refused.value.status_code, refused.value.detail) == (403, "Owners only.")
    assert permissions.has_any_active_owner(client, "u") is False


def test_a_lookup_with_no_matching_row_is_no_membership():
    class Query:
        def __getattr__(self, name):
            return lambda *args, **kwargs: None if name == "execute" else self

    assert get_membership_row(Query(), "w", "u") is None
