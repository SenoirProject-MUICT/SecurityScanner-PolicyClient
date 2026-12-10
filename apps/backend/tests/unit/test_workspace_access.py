"""Admin versus member, and members who are not active."""

import pytest
from fastapi import HTTPException

from policydesk_api.repositories.memberships import get_membership_row
from policydesk_api.services import workspace_access

ADMIN = {"role": "admin", "status": "active"}
MEMBER = {"role": "member", "status": "active"}
DISABLED_ADMIN = {"role": "admin", "status": "disabled"}
INVITED_ADMIN = {"role": "admin", "status": "invited"}


@pytest.fixture
def membership(monkeypatch):
    def use(row):
        monkeypatch.setattr(workspace_access, "get_membership_row", lambda *args: row)

    return use


@pytest.mark.parametrize(
    ("row", "expected"),
    [
        (ADMIN, True),
        (MEMBER, False),
        (DISABLED_ADMIN, False),
        (INVITED_ADMIN, False),
        (None, False),
    ],
)
def test_only_an_active_admin_is_an_admin(membership, row, expected):
    membership(row)

    assert workspace_access.is_active_admin(None, "w", "u") is expected


@pytest.mark.parametrize("row", [None, DISABLED_ADMIN, INVITED_ADMIN])
def test_inactive_or_missing_members_are_refused(membership, row):
    membership(row)

    with pytest.raises(HTTPException) as refused:
        workspace_access.require_member(None, "w", "u")

    assert refused.value.status_code == 403


def test_members_pass_the_member_check(membership):
    membership(MEMBER)

    assert workspace_access.require_member(None, "w", "u") == MEMBER


def test_members_fail_the_admin_check_with_the_given_message(membership):
    membership(MEMBER)

    with pytest.raises(HTTPException) as refused:
        workspace_access.require_admin(None, "w", "u", "Admins only.")

    assert (refused.value.status_code, refused.value.detail) == (403, "Admins only.")


def test_admins_pass_the_admin_check(membership):
    membership(ADMIN)

    workspace_access.require_admin(None, "w", "u", "Admins only.")


def test_a_lookup_with_no_matching_row_is_no_membership():
    class Query:
        def __getattr__(self, name):
            return lambda *args, **kwargs: None if name == "execute" else self

    assert get_membership_row(Query(), "w", "u") is None
