import logging
from typing import Any
from uuid import uuid4

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.images import AVATAR_MAX_BYTES, validate_image
from policydesk_api.core.picture_conversion import convert_avatar
from policydesk_api.core.picture_links import (
    AVATAR_BUCKET,
    files_of,
    object_name,
    picture_link,
    stored_value,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import profiles as repository
from policydesk_api.services import picture_storage as pictures

logger = logging.getLogger("policydesk.api.images")

_LABEL = "Profile picture"
FOLDER_PAGE_SIZE = 100


def upload_avatar(user: AuthenticatedUser, data: bytes) -> dict:
    validate_image(data, max_bytes=AVATAR_MAX_BYTES, label=_LABEL)
    converted = convert_avatar(data, label=_LABEL)
    admin = get_admin_client()
    new_name = f"{user.id}/{uuid4()}.webp"
    stored = stored_value(AVATAR_BUCKET, new_name)
    pictures.store(admin, AVATAR_BUCKET, {new_name: converted}, label=_LABEL)
    previous_url = pictures.switch(
        admin,
        AVATAR_BUCKET,
        [new_name],
        stored=stored,
        read=lambda: repository.get_avatar_url(admin, user.id),
        write=lambda: repository.set_avatar_url(admin, user.id, stored),
    )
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
    with pictures.switching:
        previous_url = repository.get_avatar_url(admin, user.id)
        if previous_url:
            repository.clear_avatar_url(admin, user.id)
    if previous_url:
        _remove_previous_object(admin, user.id, previous_url)
        logger.info("Avatar deleted user_id=%s", user.id)
    return {"avatarUrl": None}


def remove_all_files_checked(admin: Any, user_id: str) -> None:
    """Remove every avatar file for a deleted account and raise if cleanup is incomplete."""
    pictures.remove_folder_checked(admin, AVATAR_BUCKET, user_id, FOLDER_PAGE_SIZE)


def _remove_previous_object(admin: Any, user_id: str, stored: str | None) -> None:
    if not stored:
        return
    name = object_name(AVATAR_BUCKET, user_id, stored)
    if name is None:
        # The value is not logged: whoever wrote the column chose its content.
        logger.warning("Previous avatar value names no object to remove user_id=%s", user_id)
        return
    pictures.remove(admin, AVATAR_BUCKET, files_of(name))
