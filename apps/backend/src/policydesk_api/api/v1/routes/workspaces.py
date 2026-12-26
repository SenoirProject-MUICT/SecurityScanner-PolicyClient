from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.api.upload_limit import PictureUploadRoute
from policydesk_api.core.images import BANNER_MAX_BYTES
from policydesk_api.services import workspace_images as service

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


def upload_banner(
    workspace_id: str, file: Annotated[UploadFile, File()], user: CurrentUser
) -> dict:
    return service.upload_banner(user, workspace_id, _read_upload(file))


router.add_api_route(
    "/{workspace_id}/banner",
    upload_banner,
    methods=["POST"],
    route_class_override=PictureUploadRoute,
)


@router.delete("/{workspace_id}/banner")
def delete_banner(workspace_id: str, user: CurrentUser) -> dict:
    return service.delete_banner(user, workspace_id)


def _read_upload(file: UploadFile) -> bytes:
    # Never load more than the limit plus one byte: an oversized upload is refused by its size,
    # not by how much memory it can make the server allocate.
    data = file.file.read(BANNER_MAX_BYTES + 1)
    file.file.close()
    if len(data) > BANNER_MAX_BYTES:
        raise HTTPException(status_code=422, detail="Workspace banner must be 10 MB or smaller.")
    return data
