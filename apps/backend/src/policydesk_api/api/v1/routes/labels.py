from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.validation import reject_nul_bytes
from policydesk_api.services import labels as service

router = APIRouter(prefix="/labels", tags=["labels"])

MAX_POLICIES_PER_REQUEST = 200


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


class MergeLabelInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    target_id: UUID = Field(alias="targetId", description="The label that is kept.")


class LabelPoliciesInput(BaseModel):
    """Policies to put the label on and to take it off, at most 200 together."""

    model_config = ConfigDict(extra="forbid")

    add: list[UUID] = Field(default_factory=list, max_length=MAX_POLICIES_PER_REQUEST)
    remove: list[UUID] = Field(default_factory=list, max_length=MAX_POLICIES_PER_REQUEST)

    @model_validator(mode="after")
    def _one_way_and_not_too_many(self) -> "LabelPoliciesInput":
        if len(self.add) + len(self.remove) > MAX_POLICIES_PER_REQUEST:
            raise ValueError(f"Choose at most {MAX_POLICIES_PER_REQUEST} policies at a time.")
        if set(self.add) & set(self.remove):
            raise ValueError("A policy cannot be both added and removed.")
        return self


class MergedLabel(BaseModel):
    label: dict
    updatedCount: int = Field(description="Policies whose labels changed.")


class ChosenPolicies(MergedLabel):
    skippedPolicyIds: list[str] = Field(
        description="Policies left as they were because they already have 50 labels."
    )


_NOT_ALLOWED = {403: {"description": "Only a security admin or the owner can manage labels."}}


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


@router.delete(
    "/{label_id}",
    status_code=204,
    responses={
        **_NOT_ALLOWED,
        404: {"description": "No such label in this workspace."},
        409: {"description": "Policies use the label and `remove_from_policies` is not set."},
    },
)
def delete_label(
    label_id: str,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
    remove_from_policies: bool = Query(
        default=False,
        description="Also take the label off every policy. Approved policies stay approved.",
    ),
) -> None:
    service.delete_label(user, workspace_id, label_id, remove_from_policies=remove_from_policies)


@router.post(
    "/{label_id}/merge",
    response_model=MergedLabel,
    responses={**_NOT_ALLOWED, 404: {"description": "One of the two labels does not exist."}},
)
def merge_label(
    label_id: str,
    payload: MergeLabelInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    """Move every policy from this label to `targetId`, then delete this label."""
    return service.merge_label(user, workspace_id, label_id, str(payload.target_id))


@router.post(
    "/{label_id}/policies",
    response_model=ChosenPolicies,
    responses={**_NOT_ALLOWED, 404: {"description": "The label or one of the policies."}},
)
def set_label_policies(
    label_id: str,
    payload: LabelPoliciesInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    """Put the label on the `add` policies and take it off the `remove` ones, all or nothing."""
    return service.set_label_policies(
        user,
        workspace_id,
        label_id,
        [str(policy_id) for policy_id in payload.add],
        [str(policy_id) for policy_id in payload.remove],
    )
