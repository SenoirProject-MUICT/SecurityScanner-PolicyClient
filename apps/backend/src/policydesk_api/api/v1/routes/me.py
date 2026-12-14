from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.images import AVATAR_MAX_BYTES
from policydesk_api.services import profile_images as service

router = APIRouter(prefix="/me", tags=["account"])


@router.post("/avatar")
def upload_avatar(file: Annotated[UploadFile, File()], user: CurrentUser) -> dict:
    return service.upload_avatar(user, _read_upload(file))


@router.delete("/avatar")
def delete_avatar(user: CurrentUser) -> dict:
    return service.delete_avatar(user)


def _read_upload(file: UploadFile) -> bytes:
    # Never load more than the limit plus one byte: an oversized upload is refused by its size,
    # not by how much memory it can make the server allocate.
    data = file.file.read(AVATAR_MAX_BYTES + 1)
    file.file.close()
    if len(data) > AVATAR_MAX_BYTES:
        raise HTTPException(status_code=422, detail="Profile picture must be 2 MB or smaller.")
    return data
