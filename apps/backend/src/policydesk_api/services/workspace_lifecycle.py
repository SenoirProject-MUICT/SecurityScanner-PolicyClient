"""30-day deleted workspace soft-delete, listing, restore, and permanent purge lifecycle."""

import base64
import binascii
import json
import logging
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.errors import CodedError
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import workspaces as repo
from policydesk_api.schemas.workspace import RestoreWorkspaceInput
from policydesk_api.services import workspace_images

logger = logging.getLogger("policydesk.api.workspace_lifecycle")

MAX_LIST_LIMIT = 100
DEFAULT_LIST_LIMIT = 50


def soft_delete(
    admin: Any,
    workspace_id: str,
    user: AuthenticatedUser,
    *,
    workspace_name: str | None = None,
    revision: int | None = None,
) -> dict[str, Any]:
    """Transition an active workspace to deleted (30-day restore window). Idempotent on repeat."""
    data = repo.soft_delete(
        admin,
        workspace_id,
        user.id,
        expected_name=workspace_name,
        expected_revision=revision,
    )
    outcome = data.get("result")
    if outcome in ("not_found", "purging"):
        raise CodedError(404, "not_found", "This workspace could not be found.")
    if outcome == "forbidden":
        raise CodedError(403, "forbidden", "Only the workspace owner can delete this workspace.")
    if outcome == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "This workspace changed before it could be deleted. Refresh and try again.",
        )
    if outcome == "confirmation_mismatch":
        raise CodedError(
            422,
            "confirmation_mismatch",
            "Type the exact workspace name to confirm deletion.",
        )
    logger.info(
        "Workspace soft-deleted workspace_id=%s actor_id=%s outcome=%s purge_after=%s",
        workspace_id,
        user.id,
        outcome,
        data.get("purgeAfter"),
    )
    return {
        "success": True,
        "deletedAt": data["deletedAt"],
        "purgeAfter": data["purgeAfter"],
        "revision": data["revision"],
    }


def list_deleted(
    user: AuthenticatedUser,
    *,
    cursor: str | None = None,
    limit: int = DEFAULT_LIST_LIMIT,
) -> dict[str, Any]:
    """List deleted/purging workspaces owned by the signed-in user (no cross-workspace access)."""
    cursor_deleted_at: str | None = None
    cursor_id: str | None = None
    if cursor:
        cursor_deleted_at, cursor_id = _decode_cursor(cursor)
    bounded_limit = max(1, min(limit, MAX_LIST_LIMIT))
    rows = repo.list_deleted(
        get_admin_client(),
        user.id,
        limit=bounded_limit,
        cursor_deleted_at=cursor_deleted_at,
        cursor_id=cursor_id,
    )
    page = rows[:bounded_limit]
    next_cursor = _encode_cursor(page[-1]) if len(rows) > bounded_limit else None
    return {
        "items": [
            {
                "id": row["id"],
                "name": row["name"],
                "deletedAt": row["deleted_at"],
                "purgeAfter": row["purge_after"],
                "state": row["lifecycle_state"],
                "revision": row["lifecycle_revision"],
            }
            for row in page
        ],
        "nextCursor": next_cursor,
    }


def restore(
    user: AuthenticatedUser,
    workspace_id: str,
    payload: RestoreWorkspaceInput,
) -> dict[str, Any]:
    """Restore a deleted workspace before its inclusive purge_after deadline."""
    name: str | None = None
    if payload.name is not None:
        name = payload.name.strip()
        if not name or len(name) > 100:
            raise HTTPException(
                status_code=422, detail="Enter a workspace name up to 100 characters."
            )
    data = repo.restore(
        get_admin_client(),
        workspace_id,
        user.id,
        expected_revision=payload.revision,
        name=name,
    )
    outcome = data.get("result")
    if outcome == "not_found":
        raise CodedError(404, "not_found", "This workspace could not be found.")
    if outcome == "restore_window_closed":
        raise CodedError(
            410,
            "restore_window_closed",
            "The 30-day restore window for this workspace has closed.",
        )
    if outcome == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "This workspace changed before it could be restored. Refresh and try again.",
        )
    if outcome == "not_deleted":
        raise CodedError(409, "already_active", "This workspace is already active.")
    if outcome == "invalid_name":
        raise CodedError(422, "invalid_name", "Enter a workspace name up to 100 characters.")
    logger.info(
        "Workspace restored workspace_id=%s actor_id=%s revision=%s",
        workspace_id,
        user.id,
        data.get("revision"),
    )
    return {
        "workspaceId": data["workspaceId"],
        "name": data["name"],
        "state": data["state"],
        "revision": data["revision"],
        "integrationState": data["integrationState"],
    }


def purge_due(*, batch_size: int = 25, lease_seconds: int = 300, max_batches: int = 100) -> int:
    """Permanently purge workspaces past purge_after and remove their banner files.

    Drains successive due batches until none remain (or ``max_batches`` is reached).
    Returns the number of claimed workspaces whose cleanup failed and was scheduled for retry.
    """
    admin = get_admin_client()
    failures = 0
    seen: set[str] = set()
    for _ in range(max_batches):
        jobs = repo.claim_due_purges(admin, limit=batch_size, lease_seconds=lease_seconds)
        if not jobs:
            break
        progressed = False
        for job in jobs:
            workspace_id = str(job["workspace_id"])
            if workspace_id in seen:
                continue
            seen.add(workspace_id)
            progressed = True
            lease_token = str(job["lease_token"])
            state = job["state"]
            try:
                if state != "db_deleted":
                    row_result = repo.purge_row(admin, workspace_id, lease_token)
                    if row_result.get("result") == "lease_lost":
                        continue
                workspace_images.remove_all_files_checked(admin, workspace_id)
            except Exception as error:
                failures += 1
                error_type = type(error).__name__
                logger.warning(
                    "Workspace purge retry scheduled workspace_id=%s state=%s error_type=%s",
                    workspace_id,
                    state,
                    error_type,
                )
                repo.finish_purge(admin, workspace_id, lease_token, error_type=error_type)
                continue
            repo.finish_purge(admin, workspace_id, lease_token)
            logger.info("Workspace permanently purged workspace_id=%s", workspace_id)
        if not progressed:
            break
    return failures


def _encode_cursor(row: dict[str, Any]) -> str:
    payload = json.dumps(
        {"deletedAt": row["deleted_at"], "id": str(row["id"])}, separators=(",", ":")
    )
    return base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        parsed = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
        deleted_at = parsed["deletedAt"]
        row_id = str(UUID(str(parsed["id"])))
        if not isinstance(deleted_at, str) or not deleted_at:
            raise ValueError("Missing deletedAt")
    except (binascii.Error, ValueError, KeyError, TypeError, UnicodeDecodeError) as error:
        raise HTTPException(status_code=422, detail="Invalid pagination cursor.") from error
    return deleted_at, row_id
