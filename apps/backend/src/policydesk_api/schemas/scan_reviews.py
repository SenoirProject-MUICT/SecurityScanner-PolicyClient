from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Decision = Literal["safe", "risky"]
Severity = Literal["info", "low", "medium", "high", "critical"]
ReviewStatus = Literal["open", "completed", "superseded"]
RiskTypeKey = Annotated[
    str, StringConstraints(pattern=r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$", max_length=64)
]


class ReviewDecisionInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    decision: Decision
    risk_type_keys: list[RiskTypeKey] = Field(default_factory=list, max_length=100)
    severity: Severity
    reason: str = Field(min_length=1, max_length=4000)
    revision: int = Field(
        ge=0, description="The review revision displayed when the form was opened."
    )

    @model_validator(mode="after")
    def validate_risk_types(self) -> Self:
        if (self.decision == "risky") != bool(self.risk_type_keys):
            raise ValueError(
                "Select at least one risk type for a risky decision, and none for safe."
            )
        if len(set(self.risk_type_keys)) != len(self.risk_type_keys):
            raise ValueError("Risk type keys must be unique.")
        return self


class ReviewAssigneeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: UUID


class ScanReview(BaseModel):
    id: UUID
    workspace_id: UUID
    repository_id: UUID
    pr_number: int | None
    scan_run_id: UUID
    decision_scan_run_id: UUID | None
    assignee_id: UUID | None
    suggested_severity: Severity | None
    decision: Decision | None
    risk_type_keys: list[RiskTypeKey]
    severity: Severity | None
    reason: str | None
    risk_type_version: int | None
    revision: int
    decided_by: UUID | None
    decided_at: datetime | None
    superseded_at: datetime | None
    created_at: datetime


class ScanReviewEvent(BaseModel):
    id: int
    review_id: UUID
    scan_run_id: UUID | None
    actor_id: UUID | None
    kind: Literal[
        "assigned", "taken", "reassigned", "carried_over", "superseded", "completed", "edited"
    ]
    details: dict
    created_at: datetime


class RiskTypeInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    key: RiskTypeKey
    name: str = Field(min_length=1, max_length=80)
    definition: str = Field(min_length=1, max_length=240)


class RiskType(RiskTypeInput):
    custom: bool
    removed_at: datetime | None


class RiskTypeCatalogue(BaseModel):
    version: int
    types: list[RiskType]
