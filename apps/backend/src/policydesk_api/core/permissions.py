"""The workspace permission model: Owner > Security admin > Reviewer.

Every route funnels through one of these helpers so the role rules live in one
place:

- ``require_reviewer_or_above``: any active member may read.
- ``require_security_admin_or_owner``: write access to workspace content
  (policies, labels, repositories, pull requests, review decisions).
- ``require_owner``: workspace settings, members, join codes, invites, roles,
  and the danger zone (delete workspace, transfer ownership).
- ``require_github_connection_manager``: the GitHub App connection — an
  active owner of at least one workspace who is *also* an active member of
  the workspace being acted on. Both halves are required: owning some other
  workspace must never let a non-member touch this one's connection, and
  several of those paths write with the service role, where RLS would not
  stop them.
"""

from typing import Any

from fastapi import HTTPException

from policydesk_api.repositories.memberships import get_membership_row

OWNER = "owner"
SECURITY_ADMIN = "security_admin"
REVIEWER = "reviewer"
ROLES = (OWNER, SECURITY_ADMIN, REVIEWER)
# Roles that may change workspace content.
WRITE_ROLES = (OWNER, SECURITY_ADMIN)
# Roles that may be granted through set-role. A second owner can only ever be
# created by transferring ownership.
ASSIGNABLE_ROLES = (SECURITY_ADMIN, REVIEWER)

NOT_A_MEMBER = "You are not an active member of this workspace."


def require_reviewer_or_above(client: Any, workspace_id: str, user_id: str) -> dict:
    """Any active membership grants read access."""
    membership = get_membership_row(client, workspace_id, user_id)
    if not membership or membership["status"] != "active":
        raise HTTPException(status_code=403, detail=NOT_A_MEMBER)
    return membership


def is_active_security_admin_or_owner(client: Any, workspace_id: str, user_id: str) -> bool:
    membership = get_membership_row(client, workspace_id, user_id)
    return bool(
        membership and membership["status"] == "active" and membership["role"] in WRITE_ROLES
    )


def require_security_admin_or_owner(
    client: Any, workspace_id: str, user_id: str, detail: str
) -> dict:
    membership = require_reviewer_or_above(client, workspace_id, user_id)
    if membership["role"] not in WRITE_ROLES:
        raise HTTPException(status_code=403, detail=detail)
    return membership


def is_active_owner(client: Any, workspace_id: str, user_id: str) -> bool:
    membership = get_membership_row(client, workspace_id, user_id)
    return bool(membership and membership["status"] == "active" and membership["role"] == OWNER)


def require_owner(client: Any, workspace_id: str, user_id: str, detail: str) -> dict:
    membership = require_reviewer_or_above(client, workspace_id, user_id)
    if membership["role"] != OWNER:
        raise HTTPException(status_code=403, detail=detail)
    return membership


def has_any_active_owner(client: Any, user_id: str) -> bool:
    rows = (
        client.table("workspace_memberships")
        .select("id", count="exact", head=True)
        .eq("user_id", user_id)
        .eq("role", OWNER)
        .eq("status", "active")
        .execute()
    )
    return bool(rows.count)


def require_any_workspace_owner(client: Any, user_id: str, detail: str) -> None:
    """The GitHub App connection rule: an Owner of at least one workspace."""
    if not has_any_active_owner(client, user_id):
        raise HTTPException(status_code=403, detail=detail)


def is_active_member(client: Any, workspace_id: str, user_id: str) -> bool:
    membership = get_membership_row(client, workspace_id, user_id)
    return bool(membership and membership["status"] == "active")


def require_github_connection_manager(
    client: Any, workspace_id: str, user_id: str, detail: str
) -> None:
    """Who may connect or manage a workspace's GitHub App connection.

    Both halves are needed: the caller must be an active owner of at least one
    workspace, and an active member of the workspace being acted on. Checking
    membership first means a stranger who owns some other workspace is
    refused before any connection row is read or written (several of these
    paths use the service role, where RLS would not stop them).
    """
    require_reviewer_or_above(client, workspace_id, user_id)
    require_any_workspace_owner(client, user_id, detail)
