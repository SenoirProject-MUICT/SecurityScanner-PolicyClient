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
    scan_run_id: UUID  # the scan on screen: a review can move to a newer one while it is open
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
    github_state: Literal["pending", "sent", "failed", "skipped"] | None = Field(
        None, description="Where sending the decision to GitHub stands. Null when nothing is sent."
    )
    github_code: str | None = Field(None, description="Why sending failed or was skipped.")
    github_reason: str | None = None
    github_url: str | None = Field(None, description="Where the missing permission is granted.")
    github_updated_at: datetime | None = None
    pr_title: str | None = Field(
        None, description="Kept once the pull request's copy is gone, as after a disconnect."
    )
    repository_disconnected_at: datetime | None = Field(
        None, description="Since when the review's repository is disconnected and it is read-only."
    )


class ScanReviewEvent(BaseModel):
    id: int
    review_id: UUID
    scan_run_id: UUID | None
    actor_id: UUID | None
    kind: Literal[
        "assigned",
        "taken",
        "reassigned",
        "carried_over",
        "superseded",
        "completed",
        "edited",
        "resent",
    ]
    details: dict
    created_at: datetime


class ScanReviewApproval(BaseModel):
    allowed: bool = Field(description="Whether the caller may mark this review safe.")
    reason: Literal["link_required", "own_pull_request", "author_unknown"] | None = None
    eligible_reviewer_ids: list[UUID] = Field(
        description="Other workspace members who can mark it safe now."
    )


class ScanReviewSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    allow_self_approval: bool = Field(
        description="Let people mark their own pull requests safe. Off unless the owner turns it on."
    )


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


ReviewFileStatus = Literal["verified", "changed", "missing", "too_large", "not_text", "unavailable"]


class ReviewFileFinding(BaseModel):
    line_start: int
    line_end: int
    rule_id: str
    severity: Severity
    message: str


class ReviewFile(BaseModel):
    """One scanned file of a review, read from GitHub for this request and never stored."""

    path: str
    scan_run_id: UUID
    head_sha: str = Field(
        description="The commit the scan ran on; the text is read at this commit."
    )
    sha256: str = Field(description="The hash the scanner recorded for this file.")
    status: ReviewFileStatus = Field(
        description=(
            "verified: the text matches the recorded hash. changed: the file at this commit no "
            "longer matches the scan, so no text is returned. missing, too_large, not_text and "
            "unavailable: no text could be shown."
        )
    )
    content: str | None = Field(
        description=(
            "The file text, only when status is verified. Invisible characters (zero-width, "
            "bidirectional controls, Unicode tag characters and the like) are replaced by their "
            "code point, for example ⟨U+200B⟩, so people can see them; line breaks are kept, so "
            "line numbers match the findings. The hash covers the original bytes."
        )
    )
    invisible_count: int = Field(description="How many characters in content were made visible.")
    hidden_text: str | None = Field(
        description="Text hidden in Unicode tag characters, decoded, if there was any."
    )
    findings: list[ReviewFileFinding] = Field(
        description="What the scanner found in this file, for marking lines."
    )
