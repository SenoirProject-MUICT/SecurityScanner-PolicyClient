from typing import Annotated, Literal, Self
from uuid import UUID

from fastapi import APIRouter, File, HTTPException, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, model_validator

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.api.picture_route import PictureRoute
from policydesk_api.core.images import AVATAR_MAX_BYTES
from policydesk_api.services import administration, preferences, whats_new
from policydesk_api.services import profile_images as service

router = APIRouter(prefix="/me", tags=["account"])


class ReadVersionInput(BaseModel):
    version: str = Field(pattern=r"^\d{1,6}\.\d{1,6}\.\d{1,6}$")


class PreferencesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    checksLabel: Literal["checks", "pipeline"] | None = None  # noqa: N815 - the public JSON name
    language: Literal["en", "th"] | None = None

    @model_validator(mode="after")
    def require_update(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("Provide at least one preference to update.")
        for field_name in self.model_fields_set:
            if getattr(self, field_name) is None:
                raise ValueError(f"{field_name} must not be null.")
        return self


@router.get("/whats-new")
def get_whats_new(user: CurrentUser) -> dict:
    return whats_new.get_state(user)


@router.put("/whats-new")
def mark_whats_new_read(payload: ReadVersionInput, user: CurrentUser) -> dict:
    return whats_new.mark_read(user, payload.version)


@router.get("/preferences")
def get_preferences(user: CurrentUser) -> dict:
    return preferences.get_preferences(user)


@router.put("/preferences")
def put_preferences(payload: PreferencesInput, user: CurrentUser) -> dict:
    return preferences.update_preferences(
        user, checks_label=payload.checksLabel, language=payload.language
    )


def upload_avatar(file: Annotated[UploadFile, File()], user: CurrentUser) -> dict:
    return service.upload_avatar(user, _read_upload(file))


router.add_api_route("/avatar", upload_avatar, methods=["POST"], route_class_override=PictureRoute)


def delete_avatar(user: CurrentUser) -> dict:
    return service.delete_avatar(user)


router.add_api_route(
    "/avatar", delete_avatar, methods=["DELETE"], route_class_override=PictureRoute
)


def _read_upload(file: UploadFile) -> bytes:
    # Never load more than the limit plus one byte: an oversized upload is refused by its size,
    # not by how much memory it can make the server allocate.
    data = file.file.read(AVATAR_MAX_BYTES + 1)
    file.file.close()
    if len(data) > AVATAR_MAX_BYTES:
        raise HTTPException(status_code=422, detail="Profile picture must be 10 MB or smaller.")
    return data


@router.get("/ownership-offer")
def get_ownership_offer(user: CurrentUser):
    return administration.transfer(user, "offer") or Response(status_code=204)


@router.post("/ownership-offer/{transfer_id}/accept")
def accept_ownership_offer(transfer_id: UUID, user: CurrentUser) -> dict:
    administration.limit_write(user)
    administration.transfer(user, "accept", transfer_id=str(transfer_id))
    return {"isPlatformOwner": True}


@router.post("/ownership-offer/{transfer_id}/decline", status_code=204)
def decline_ownership_offer(transfer_id: UUID, user: CurrentUser) -> None:
    administration.limit_write(user)
    administration.transfer(user, "decline", transfer_id=str(transfer_id))
