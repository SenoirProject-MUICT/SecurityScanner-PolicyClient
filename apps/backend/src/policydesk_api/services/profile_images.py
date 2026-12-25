import logging
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.images import AVATAR_MAX_BYTES, extension_for, validate_image
from policydesk_api.core.picture_links import AVATAR_BUCKET, object_name, picture_link, stored_value
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import profiles as repository

logger = logging.getLogger("policydesk.api.images")

_LABEL = "Profile picture"


def upload_avatar(user: AuthenticatedUser, data: bytes) -> dict:
    mime_type = validate_image(data, max_bytes=AVATAR_MAX_BYTES, label=_LABEL)
    admin = get_admin_client()
    previous_url = repository.get_avatar_url(admin, user.id)
    new_name = f"{user.id}/{uuid4()}.{extension_for(mime_type)}"
    _upload(admin, user.id, new_name, data, mime_type)
    stored = stored_value(AVATAR_BUCKET, new_name)
    repository.set_avatar_url(admin, user.id, stored)
    _remove_previous_object(admin, user.id, previous_url)
    logger.info(
        "Avatar uploaded user_id=%s object_name=%s replaced_previous=%s",
        user.id,
        new_name,
        bool(previous_url),
    )
    return {"avatarUrl": picture_link(AVATAR_BUCKET, user.id, stored)}


def delete_avatar(user: AuthenticatedUser) -> dict:
    admin = get_admin_client()
    previous_url = repository.get_avatar_url(admin, user.id)
    if previous_url:
        repository.clear_avatar_url(admin, user.id)
        _remove_previous_object(admin, user.id, previous_url)
        logger.info("Avatar deleted user_id=%s", user.id)
    return {"avatarUrl": None}


def _upload(admin: Any, user_id: str, name: str, data: bytes, mime_type: str) -> None:
    # A unique object for every upload: replaced images keep a new URL, so caches never serve the old one.
    options = {
        "content-type": mime_type,
        "cache-control": "max-age=31536000, immutable",
        "upsert": "false",
    }
    try:
        admin.storage.from_(AVATAR_BUCKET).upload(name, data, options)
    except Exception as error:
        logger.error(
            "Avatar storage upload failed user_id=%s error_type=%s",
            user_id,
            type(error).__name__,
        )
        raise HTTPException(
            status_code=502, detail=f"{_LABEL} could not be stored. Try again."
        ) from error


def _remove_previous_object(admin: Any, user_id: str, stored: str | None) -> None:
    if not stored:
        return
    name = object_name(AVATAR_BUCKET, user_id, stored)
    if name is None:
        # The value is not logged: whoever wrote the column chose its content.
        logger.warning("Previous avatar value names no object to remove user_id=%s", user_id)
        return
    try:
        admin.storage.from_(AVATAR_BUCKET).remove([name])
    except Exception as error:
        # The row already points at the new image; an orphaned object is cleanup, not a failed upload.
        logger.warning(
            "Previous avatar object could not be removed error_type=%s", type(error).__name__
        )
