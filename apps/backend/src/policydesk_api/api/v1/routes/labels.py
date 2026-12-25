from typing import Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, field_validator

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.validation import reject_nul_bytes
from policydesk_api.services import labels as service

router = APIRouter(prefix="/labels", tags=["labels"])


LabelColor = Literal["green", "teal", "blue", "purple", "rose", "amber", "grey"]


class LabelInput(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    color: LabelColor | None = Field(
        default=None,
        description=(
            "Omit to keep the label's colour. A new label then gets one worked out from its name."
        ),
    )
    description: str | None = Field(
        default=None,
        description="What the label is for, at most 140 characters. Omit to keep it.",
    )

    @field_validator("name", "description")
    @classmethod
    def _no_nul_text(cls, value: str | None) -> str | None:
        reject_nul_bytes(value)
        return value


@router.get("")
def list_labels(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> list[dict]:
    return service.list_labels(user, workspace_id)


@router.post("", status_code=201)
def create_label(
    payload: LabelInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return service.create_label(
        user, workspace_id, payload.name, color=payload.color, description=payload.description
    )


@router.patch("/{label_id}")
def update_label(
    label_id: str, payload: LabelInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return service.update_label(
        user,
        workspace_id,
        label_id,
        payload.name,
        color=payload.color,
        description=payload.description,
    )


@router.delete("/{label_id}", status_code=204)
def delete_label(label_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)) -> None:
    service.delete_label(user, workspace_id, label_id)
