import logging
import re
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.images import AVATAR_MAX_BYTES, extension_for, validate_image
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import profiles as repository

logger = logging.getLogger("policydesk.api.images")

AVATAR_BUCKET = "avatars"
_LABEL = "Profile picture"


def upload_avatar(user: AuthenticatedUser, data: bytes) -> dict:
    mime_type = validate_image(data, max_bytes=AVATAR_MAX_BYTES, label=_LABEL)
    admin = get_admin_client()
    previous_url = repository.get_avatar_url(admin, user.id)
    object_name = f"{user.id}/{uuid4()}.{extension_for(mime_type)}"
    public_url = _upload(admin, user.id, object_name, data, mime_type)
    repository.set_avatar_url(admin, user.id, public_url)
    _remove_previous_object(admin, previous_url)
    logger.info(
        "Avatar uploaded user_id=%s object_name=%s replaced_previous=%s",
        user.id,
        object_name,
        bool(previous_url),
    )
    return {"avatarUrl": public_url}


def delete_avatar(user: AuthenticatedUser) -> dict:
    admin = get_admin_client()
    previous_url = repository.get_avatar_url(admin, user.id)
    if previous_url:
        repository.clear_avatar_url(admin, user.id)
        _remove_previous_object(admin, previous_url)
        logger.info("Avatar deleted user_id=%s", user.id)
    return {"avatarUrl": None}


def _upload(admin: Any, user_id: str, object_name: str, data: bytes, mime_type: str) -> str:
    # A unique object for every upload: replaced images keep a new URL, so caches never serve the old one.
    options = {
        "content-type": mime_type,
        "cache-control": "max-age=31536000, immutable",
        "upsert": "false",
    }
    try:
        admin.storage.from_(AVATAR_BUCKET).upload(object_name, data, options)
        return admin.storage.from_(AVATAR_BUCKET).get_public_url(object_name)
    except Exception as error:
        logger.error(
            "Avatar storage upload failed user_id=%s error_type=%s",
            user_id,
            type(error).__name__,
        )
        raise HTTPException(
            status_code=502, detail=f"{_LABEL} could not be stored. Try again."
        ) from error


def _remove_previous_object(admin: Any, url: str | None) -> None:
    if not url:
        return
    match = re.search(rf"/object/public/{re.escape(AVATAR_BUCKET)}/(.+)$", url)
    if not match:
        logger.warning("Could not parse the previous avatar object name from its url=%s", url)
        return
    try:
        admin.storage.from_(AVATAR_BUCKET).remove([match.group(1)])
    except Exception as error:
        # The row already points at the new image; an orphaned object is cleanup, not a failed upload.
        logger.warning(
            "Previous avatar object could not be removed error_type=%s", type(error).__name__
        )
