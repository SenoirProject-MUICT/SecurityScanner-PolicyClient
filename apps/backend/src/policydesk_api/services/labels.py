from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import (
    require_reviewer_or_above,
    require_security_admin_or_owner,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import labels as repository
from policydesk_api.services.avatars import add_avatar_urls

MIN_LABEL_LENGTH = 2
MAX_LABEL_LENGTH = 32
MAX_DESCRIPTION_LENGTH = 140
DUPLICATE_LABEL = "A label with this name already exists."
WRITE_LABELS = "Only a security admin or the owner can manage labels."


def list_labels(user: AuthenticatedUser, workspace_id: str) -> list[dict]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    labels = [_map_label(row) for row in repository.list_label_rows(user.supabase, workspace_id)]
    return add_avatar_urls(
        get_admin_client(), labels, id_key="ownerId", out_key="createdByAvatarUrl"
    )


def create_label(
    user: AuthenticatedUser,
    workspace_id: str,
    raw_name: str,
    *,
    color: str | None = None,
    description: str | None = None,
) -> dict:
    name = _clean_name(raw_name)
    description = _clean_description(description)
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_LABELS)
    try:
        row = repository.create_label_row(
            get_admin_client(),
            workspace_id,
            user.id,
            user.name,
            name,
            color=color,
            description=description,
        )
    except APIError as error:
        if error.code == "23505":
            raise HTTPException(status_code=409, detail=DUPLICATE_LABEL) from error
        raise
    return _map_label(row)


def update_label(
    user: AuthenticatedUser,
    workspace_id: str,
    label_id: str,
    raw_name: str,
    *,
    color: str | None = None,
    description: str | None = None,
) -> dict:
    name = _clean_name(raw_name)
    description = _clean_description(description)
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_LABELS)
    try:
        row = repository.rename_label_row(
            get_admin_client(),
            workspace_id,
            label_id,
            name,
            color=color,
            description=description,
            actor_id=user.id,
            actor_name=user.name,
        )
    except APIError as error:
        if error.code == "23505":
            raise HTTPException(status_code=409, detail=DUPLICATE_LABEL) from error
        raise
    if not row:
        raise HTTPException(status_code=404, detail="This label could not be found.")
    return _map_label(row)


def delete_label(user: AuthenticatedUser, workspace_id: str, label_id: str) -> None:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_LABELS)
    admin = get_admin_client()
    existing = repository.get_label_row(admin, label_id, workspace_id)
    if not existing:
        raise HTTPException(status_code=404, detail="This label could not be found.")
    # Labels still assigned to policies can't be deleted; remove them from those policies first.
    in_use = repository.count_policies_with_label(admin, workspace_id, existing["name"])
    if in_use:
        raise HTTPException(
            status_code=409,
            detail=f"This label is used by {in_use} {'policy' if in_use == 1 else 'policies'}. Remove it from {'that policy' if in_use == 1 else 'those policies'} first.",
        )
    repository.delete_label_row(admin, label_id, workspace_id)


def _clean_name(raw_name: str) -> str:
    name = raw_name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Enter a label name.")
    if not (MIN_LABEL_LENGTH <= len(name) <= MAX_LABEL_LENGTH):
        raise HTTPException(
            status_code=422,
            detail=f"Label name must be between {MIN_LABEL_LENGTH} and {MAX_LABEL_LENGTH} characters.",
        )
    return name


def _clean_description(raw: str | None) -> str | None:
    if raw is None:
        return None
    description = raw.strip()
    if len(description) > MAX_DESCRIPTION_LENGTH:
        raise HTTPException(
            status_code=422, detail=f"Use {MAX_DESCRIPTION_LENGTH} characters or fewer."
        )
    return description


def _map_label(row: dict) -> dict:
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "name": row["name"],
        "color": row["color"],
        "description": row["description"],
        "ownerId": row.get("owner_id") or "",
        "createdBy": row.get("created_by") or "",
        "createdAt": row["created_at"],
    }
