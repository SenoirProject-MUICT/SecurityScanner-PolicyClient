from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from policydesk_api.core.validation import parse_iso_date, reject_nul_bytes

MIN_POLICY_NAME_LENGTH = 3
MAX_POLICY_NAME_LENGTH = 160
MAX_POLICY_LABELS = 50
MAX_POLICY_LABEL_LENGTH = 32
MIN_EFFECTIVE_YEAR = 1900
MAX_EFFECTIVE_YEAR = 2100


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


def _validate_effective_date(value: str | None) -> str | None:
    parsed = parse_iso_date(value)
    if parsed is None:
        return None
    if not (MIN_EFFECTIVE_YEAR <= date.fromisoformat(parsed).year <= MAX_EFFECTIVE_YEAR):
        raise ValueError(
            f"Dates must be between {MIN_EFFECTIVE_YEAR}-01-01 and {MAX_EFFECTIVE_YEAR}-12-31."
        )
    return parsed


class PolicyInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    name: str = Field(min_length=1, max_length=MAX_POLICY_NAME_LENGTH)
    description: str = Field(default="", max_length=10000)
    labels: list[str] = Field(default_factory=list, max_length=MAX_POLICY_LABELS)
    # Authors keep a draft or save the policy. Anything but "draft" means "save it";
    # the workspace's review setting decides whether that submits or publishes.
    status: Literal["draft", "pending", "active"] = "draft"
    effective_from: str | None = None
    effective_until: str | None = None

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        reject_nul_bytes(value)
        cleaned = value.strip()
        if len(cleaned) < MIN_POLICY_NAME_LENGTH:
            raise ValueError(
                f"Policy name must be at least {MIN_POLICY_NAME_LENGTH} non-whitespace characters."
            )
        if len(cleaned) > MAX_POLICY_NAME_LENGTH:
            raise ValueError(f"Policy name cannot exceed {MAX_POLICY_NAME_LENGTH} characters.")
        return cleaned

    @field_validator("description")
    @classmethod
    def _validate_description(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value

    @field_validator("labels")
    @classmethod
    def _validate_labels(cls, values: list[str]) -> list[str]:
        if len(values) > MAX_POLICY_LABELS:
            raise ValueError(f"A policy can have at most {MAX_POLICY_LABELS} labels.")
        cleaned_labels: list[str] = []
        seen: set[str] = set()
        for raw in values:
            reject_nul_bytes(raw)
            cleaned = raw.strip()
            if not cleaned:
                raise ValueError("Labels cannot be empty.")
            if len(cleaned) > MAX_POLICY_LABEL_LENGTH:
                raise ValueError(f"Each label can be at most {MAX_POLICY_LABEL_LENGTH} characters.")
            key = cleaned.lower()
            if key in seen:
                raise ValueError("Duplicate labels are not allowed.")
            seen.add(key)
            cleaned_labels.append(cleaned)
        return cleaned_labels

    @field_validator("effective_from", "effective_until")
    @classmethod
    def _valid_date(cls, value: str | None) -> str | None:
        return _validate_effective_date(value)

    @model_validator(mode="after")
    def _valid_date_range(self) -> "PolicyInput":
        if (
            self.effective_from
            and self.effective_until
            and self.effective_until < self.effective_from
        ):
            raise ValueError("The end date must be on or after the start date.")
        return self


class PolicyUpdateInput(PolicyInput):
    expected_version: int = Field(ge=1)


class PolicyStatusInput(BaseModel):
    status: Literal["active", "inactive"]


class ApprovalDecisionInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    note: str = Field(default="", max_length=1000)
    expected_version: int | None = Field(default=None, ge=1)

    @field_validator("note")
    @classmethod
    def _no_nul_note(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value


class ReviewDecisionInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    note: str = Field(default="", max_length=1000)
    expected_version: int = Field(ge=1)

    @field_validator("note")
    @classmethod
    def _no_nul_note(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value


class ActivityInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    policy_name: str = Field(min_length=1, max_length=MAX_POLICY_NAME_LENGTH)
    activity_type: Literal["added", "removed", "draft", "scheduled"]

    @field_validator("policy_name")
    @classmethod
    def _no_nul_policy_name(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value
