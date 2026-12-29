import logging
from typing import Any
from uuid import uuid4

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.images import BANNER_MAX_BYTES, validate_image
from policydesk_api.core.permissions import require_owner
from policydesk_api.core.picture_conversion import convert_banner
from policydesk_api.core.picture_links import (
    BANNER_BUCKET,
    banner_fields,
    files_of,
    object_name,
    stored_value,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import workspaces as repository
from policydesk_api.services import picture_storage as pictures

logger = logging.getLogger("policydesk.api.images")

BANNER_LABEL = "Workspace banner"
ICON_LABEL = "Small workspace banner"
# Files listed, and then removed, per storage request.
FOLDER_PAGE_SIZE = 100


def upload_banner(
    user: AuthenticatedUser, workspace_id: str, data: bytes, icon: bytes | None = None
) -> dict:
    """Save the banner's copies. `icon`, when given, is the picture its square copy is made from."""

    def only_the_owner() -> None:
        require_owner(
            user.supabase,
            workspace_id,
            user.id,
            f"Only the workspace owner can change the {BANNER_LABEL.lower()}.",
        )

    only_the_owner()
    sent = [(data, BANNER_LABEL)] + ([] if icon is None else [(icon, ICON_LABEL)])
    for picture, label in sent:
        if icon is not None and not picture:  # With two files, say which one is empty.
            raise HTTPException(
                status_code=422, detail=f"The selected file for the {label.lower()} is empty."
            )
        validate_image(picture, max_bytes=BANNER_MAX_BYTES, label=label)
    converted = convert_banner(data, label=BANNER_LABEL, icon=icon, icon_label=ICON_LABEL)
    admin = get_admin_client()
    new_name = f"{workspace_id}/{uuid4()}-wide.webp"
    files = dict(zip(files_of(new_name), (converted.wide, converted.icon), strict=True))
    stored = stored_value(BANNER_BUCKET, new_name)
    pictures.store(admin, BANNER_BUCKET, files, label=BANNER_LABEL)
    previous_url = pictures.switch(
        admin,
        BANNER_BUCKET,
        list(files),
        stored=stored,
        read=lambda: repository.get_banner_url(admin, workspace_id),
        write=lambda: repository.set_banner_url(admin, workspace_id, stored, converted.placeholder),
        allowed=only_the_owner,
    )
    _remove_previous_objects(admin, workspace_id, previous_url)
    logger.info(
        "Workspace banner uploaded workspace_id=%s actor_id=%s object_name=%s replaced_previous=%s",
        workspace_id,
        user.id,
        new_name,
        bool(previous_url),
    )
    return banner_fields(workspace_id, stored, converted.placeholder)


def delete_banner(user: AuthenticatedUser, workspace_id: str) -> dict:
    require_owner(
        user.supabase,
        workspace_id,
        user.id,
        f"Only the workspace owner can change the {BANNER_LABEL.lower()}.",
    )
    admin = get_admin_client()
    with pictures.switching:
        previous_url = repository.get_banner_url(admin, workspace_id)
        if previous_url:
            repository.clear_banner_url(admin, workspace_id)
    if previous_url:
        _remove_previous_objects(admin, workspace_id, previous_url)
        logger.info("Workspace banner deleted workspace_id=%s actor_id=%s", workspace_id, user.id)
    return banner_fields(workspace_id, None, None)


def remove_all_files(admin: Any, workspace_id: str) -> None:
    """Remove every banner file of a deleted workspace, so none stays reachable by its link."""
    pictures.remove_folder(admin, BANNER_BUCKET, workspace_id, FOLDER_PAGE_SIZE)


def remove_all_files_checked(admin: Any, workspace_id: str) -> None:
    """Remove every banner file of a purged workspace and raise if cleanup is incomplete."""
    pictures.remove_folder_checked(admin, BANNER_BUCKET, workspace_id, FOLDER_PAGE_SIZE)


def _remove_previous_objects(admin: Any, workspace_id: str, stored: str | None) -> None:
    if not stored:
        return
    name = object_name(BANNER_BUCKET, workspace_id, stored)
    if name is None:
        # The value is not logged: whoever wrote the column chose its content.
        logger.warning(
            "Previous banner value names no object to remove workspace_id=%s", workspace_id
        )
        return
    pictures.remove(admin, BANNER_BUCKET, files_of(name))
