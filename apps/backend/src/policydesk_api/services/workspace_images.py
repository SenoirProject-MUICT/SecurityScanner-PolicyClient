import logging
import re
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.images import BANNER_MAX_BYTES, extension_for, validate_image
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import workspaces as repository
from policydesk_api.services.workspace_access import require_admin

logger = logging.getLogger("policydesk.api.images")

BANNER_BUCKET = "workspace-banners"
_LABEL = "Workspace banner"


def upload_banner(user: AuthenticatedUser, workspace_id: str, data: bytes) -> dict:
    require_admin(
        user.supabase,
        workspace_id,
        user.id,
        f"Only workspace admins can change the {_LABEL.lower()}.",
    )
    mime_type = validate_image(data, max_bytes=BANNER_MAX_BYTES, label=_LABEL)
    admin = get_admin_client()
    previous_url = repository.get_banner_url(admin, workspace_id)
    object_name = f"{workspace_id}/{uuid4()}.{extension_for(mime_type)}"
    public_url = _upload(admin, workspace_id, object_name, data, mime_type)
    repository.set_banner_url(admin, workspace_id, public_url)
    _remove_previous_object(admin, previous_url)
    logger.info(
        "Workspace banner uploaded workspace_id=%s actor_id=%s object_name=%s replaced_previous=%s",
        workspace_id,
        user.id,
        object_name,
        bool(previous_url),
    )
    return {"bannerUrl": public_url}


def delete_banner(user: AuthenticatedUser, workspace_id: str) -> dict:
    require_admin(
        user.supabase,
        workspace_id,
        user.id,
        f"Only workspace admins can change the {_LABEL.lower()}.",
    )
    admin = get_admin_client()
    previous_url = repository.get_banner_url(admin, workspace_id)
    if previous_url:
        repository.clear_banner_url(admin, workspace_id)
        _remove_previous_object(admin, previous_url)
        logger.info("Workspace banner deleted workspace_id=%s actor_id=%s", workspace_id, user.id)
    return {"bannerUrl": None}


def _upload(admin: Any, workspace_id: str, object_name: str, data: bytes, mime_type: str) -> str:
    # A unique object for every upload: replaced images keep a new URL, so caches never serve the old one.
    options = {
        "content-type": mime_type,
        "cache-control": "max-age=31536000, immutable",
        "upsert": "false",
    }
    try:
        admin.storage.from_(BANNER_BUCKET).upload(object_name, data, options)
        return admin.storage.from_(BANNER_BUCKET).get_public_url(object_name)
    except Exception as error:
        logger.error(
            "Workspace banner storage upload failed workspace_id=%s error_type=%s",
            workspace_id,
            type(error).__name__,
        )
        raise HTTPException(
            status_code=502, detail=f"{_LABEL} could not be stored. Try again."
        ) from error


def _remove_previous_object(admin: Any, url: str | None) -> None:
    if not url:
        return
    match = re.search(rf"/object/public/{re.escape(BANNER_BUCKET)}/(.+)$", url)
    if not match:
        logger.warning("Could not parse the previous banner object name from its url=%s", url)
        return
    try:
        admin.storage.from_(BANNER_BUCKET).remove([match.group(1)])
    except Exception as error:
        # The row already points at the new image; an orphaned object is cleanup, not a failed upload.
        logger.warning(
            "Previous banner object could not be removed error_type=%s", type(error).__name__
        )
