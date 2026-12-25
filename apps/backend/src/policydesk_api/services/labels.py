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
NOT_FOUND = "This label could not be found."
SAME_LABEL = "Choose a different label to merge into."
POLICY_NOT_FOUND = "This policy could not be found. Refresh the page and try again."
# The database's own refusal when a policy in the request is not in the workspace.
POLICY_GONE = "A policy in this request could not be found."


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
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return _map_label(row)


def delete_label(
    user: AuthenticatedUser,
    workspace_id: str,
    label_id: str,
    *,
    remove_from_policies: bool = False,
) -> None:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_LABELS)
    result = repository.delete_label_row(
        get_admin_client(),
        workspace_id,
        label_id,
        remove_from_policies=remove_from_policies,
        actor_id=user.id,
        actor_name=user.name,
    )
    if not result:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if not result["deleted"]:
        in_use = result["policy_count"]
        raise HTTPException(
            status_code=409,
            detail=f"This label is used by {in_use} {'policy' if in_use == 1 else 'policies'}. Remove it from {'that policy' if in_use == 1 else 'those policies'} first.",
        )


def merge_label(user: AuthenticatedUser, workspace_id: str, label_id: str, target_id: str) -> dict:
    """``label_id`` goes into ``target_id``, which is kept."""
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_LABELS)
    if label_id.lower() == target_id.lower():
        raise HTTPException(status_code=422, detail=SAME_LABEL)
    result = repository.merge_label_row(
        get_admin_client(),
        workspace_id,
        label_id,
        target_id,
        actor_id=user.id,
        actor_name=user.name,
    )
    if not result:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return {"label": _map_label(result["label_row"]), "updatedCount": result["updated_count"]}


def set_label_policies(
    user: AuthenticatedUser,
    workspace_id: str,
    label_id: str,
    add: list[str],
    remove: list[str],
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_LABELS)
    try:
        result = repository.set_label_policies_row(
            get_admin_client(),
            workspace_id,
            label_id,
            add,
            remove,
            actor_id=user.id,
            actor_name=user.name,
        )
    except APIError as error:
        if error.message == POLICY_GONE:
            raise HTTPException(status_code=404, detail=POLICY_NOT_FOUND) from error
        raise
    if not result:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return {
        "label": _map_label(result["label_row"]),
        "updatedCount": result["updated_count"],
        "skippedPolicyIds": result["skipped_policy_ids"],
    }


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
