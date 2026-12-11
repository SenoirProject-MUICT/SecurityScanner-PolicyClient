from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from policydesk_api.core.validation import parse_iso_date, reject_nul_bytes


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class PolicyInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=10000)
    labels: list[str] = Field(default_factory=list)
    # Authors keep a draft or save the policy. Anything but "draft" means "save it";
    # the workspace's review setting decides whether that submits or publishes.
    status: Literal["draft", "pending", "active"] = "draft"
    effective_from: str | None = None
    effective_until: str | None = None

    @field_validator("name", "description")
    @classmethod
    def _no_nul_text(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value

    @field_validator("labels")
    @classmethod
    def _no_nul_labels(cls, values: list[str]) -> list[str]:
        for label in values:
            reject_nul_bytes(label)
        return values

    @field_validator("effective_from", "effective_until")
    @classmethod
    def _valid_date(cls, value: str | None) -> str | None:
        return parse_iso_date(value)

    @model_validator(mode="after")
    def _valid_date_range(self) -> "PolicyInput":
        if (
            self.effective_from
            and self.effective_until
            and self.effective_until < self.effective_from
        ):
            raise ValueError("The end date must be on or after the start date.")
        return self


class PolicyStatusInput(BaseModel):
    status: Literal["active", "inactive"]


class ApprovalDecisionInput(BaseModel):
    note: str = Field(default="", max_length=1000)

    @field_validator("note")
    @classmethod
    def _no_nul_note(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value


class ActivityInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    policy_name: str
    activity_type: Literal["added", "removed", "draft", "scheduled"]

    @field_validator("policy_name")
    @classmethod
    def _no_nul_policy_name(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value
