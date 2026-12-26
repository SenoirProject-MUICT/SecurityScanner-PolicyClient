import logging
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.images import BANNER_MAX_BYTES, extension_for, validate_image
from policydesk_api.core.permissions import require_owner
from policydesk_api.core.picture_links import BANNER_BUCKET, object_name, picture_link, stored_value
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import workspaces as repository

logger = logging.getLogger("policydesk.api.images")

_LABEL = "Workspace banner"


def upload_banner(user: AuthenticatedUser, workspace_id: str, data: bytes) -> dict:
    require_owner(
        user.supabase,
        workspace_id,
        user.id,
        f"Only the workspace owner can change the {_LABEL.lower()}.",
    )
    mime_type = validate_image(data, max_bytes=BANNER_MAX_BYTES, label=_LABEL)
    admin = get_admin_client()
    previous_url = repository.get_banner_url(admin, workspace_id)
    new_name = f"{workspace_id}/{uuid4()}.{extension_for(mime_type)}"
    _upload(admin, workspace_id, new_name, data, mime_type)
    stored = stored_value(BANNER_BUCKET, new_name)
    repository.set_banner_url(admin, workspace_id, stored)
    _remove_previous_object(admin, workspace_id, previous_url)
    logger.info(
        "Workspace banner uploaded workspace_id=%s actor_id=%s object_name=%s replaced_previous=%s",
        workspace_id,
        user.id,
        new_name,
        bool(previous_url),
    )
    return {"bannerUrl": picture_link(BANNER_BUCKET, workspace_id, stored)}


def delete_banner(user: AuthenticatedUser, workspace_id: str) -> dict:
    require_owner(
        user.supabase,
        workspace_id,
        user.id,
        f"Only the workspace owner can change the {_LABEL.lower()}.",
    )
    admin = get_admin_client()
    previous_url = repository.get_banner_url(admin, workspace_id)
    if previous_url:
        repository.clear_banner_url(admin, workspace_id)
        _remove_previous_object(admin, workspace_id, previous_url)
        logger.info("Workspace banner deleted workspace_id=%s actor_id=%s", workspace_id, user.id)
    return {"bannerUrl": None}


def _upload(admin: Any, workspace_id: str, name: str, data: bytes, mime_type: str) -> None:
    # A unique object for every upload: replaced images keep a new URL, so caches never serve the old one.
    options = {
        "content-type": mime_type,
        "cache-control": "max-age=31536000, immutable",
        "upsert": "false",
    }
    try:
        admin.storage.from_(BANNER_BUCKET).upload(name, data, options)
    except Exception as error:
        logger.error(
            "Workspace banner storage upload failed workspace_id=%s error_type=%s",
            workspace_id,
            type(error).__name__,
        )
        raise HTTPException(
            status_code=502, detail=f"{_LABEL} could not be stored. Try again."
        ) from error


def _remove_previous_object(admin: Any, workspace_id: str, stored: str | None) -> None:
    if not stored:
        return
    name = object_name(BANNER_BUCKET, workspace_id, stored)
    if name is None:
        # The value is not logged: whoever wrote the column chose its content.
        logger.warning(
            "Previous banner value names no object to remove workspace_id=%s", workspace_id
        )
        return
    try:
        admin.storage.from_(BANNER_BUCKET).remove([name])
    except Exception as error:
        # The row already points at the new image; an orphaned object is cleanup, not a failed upload.
        logger.warning(
            "Previous banner object could not be removed error_type=%s", type(error).__name__
        )
