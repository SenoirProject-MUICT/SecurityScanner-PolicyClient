from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.api.picture_route import PictureRoute
from policydesk_api.core.images import BANNER_MAX_BYTES
from policydesk_api.services import workspace_images as service

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


def upload_banner(
    workspace_id: str,
    file: Annotated[UploadFile, File()],
    user: CurrentUser,
    icon: Annotated[UploadFile | None, File()] = None,
) -> dict:
    return service.upload_banner(
        user,
        workspace_id,
        _read_upload(file, service.BANNER_LABEL),
        icon=None if icon is None else _read_upload(icon, service.ICON_LABEL),
    )


router.add_api_route(
    "/{workspace_id}/banner",
    upload_banner,
    methods=["POST"],
    route_class_override=PictureRoute,
)


def delete_banner(workspace_id: str, user: CurrentUser) -> dict:
    return service.delete_banner(user, workspace_id)


router.add_api_route(
    "/{workspace_id}/banner",
    delete_banner,
    methods=["DELETE"],
    route_class_override=PictureRoute,
)


def _read_upload(file: UploadFile, label: str) -> bytes:
    # Never load more than the limit plus one byte: an oversized upload is refused by its size,
    # not by how much memory it can make the server allocate.
    data = file.file.read(BANNER_MAX_BYTES + 1)
    file.file.close()
    if len(data) > BANNER_MAX_BYTES:
        raise HTTPException(status_code=422, detail=f"{label} must be 10 MB or smaller.")
    return data
