from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from policydesk_api.schemas.scan_reviews import Decision, RiskTypeKey, Severity

RetentionDays = Literal[30, 90, 365]


class TrainingRetentionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    retention_days: RetentionDays | None
    """Days to keep file text; null keeps it forever."""


class TrainingSettings(BaseModel):
    retention_days: RetentionDays | None
    updated_by: UUID | None = None
    updated_at: datetime | None = None


class TrainingExclusionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    excluded: StrictBool


class TrainingSampleExclusion(BaseModel):
    id: UUID
    excluded: bool
    excluded_by: UUID | None
    excluded_at: datetime | None


Disagreement = Literal["scanner-too-cautious", "scanner-missed", "severity-differs"]
DownloadFormat = Literal["messages", "sharegpt", "alpaca", "csv", "full"]


class TrainingFilters(BaseModel):
    """The on-screen filters. The list, the summary and every download read them the same way."""

    model_config = ConfigDict(extra="forbid")

    decision: Decision | None = None
    risk_type: RiskTypeKey | None = None
    severity: Severity | None = None
    disagreements_only: bool = False
    repository_id: UUID | None = None
    reviewer_id: UUID | None = None
    from_date: date | None = Field(default=None, description="First day, UTC, inclusive.")
    to_date: date | None = Field(default=None, description="Last day, UTC, inclusive.")

    @model_validator(mode="after")
    def validate_dates(self) -> Self:
        if self.from_date and self.to_date and self.from_date > self.to_date:
            raise ValueError("The first day must not be after the last day.")
        return self

    def to_rpc(self) -> dict[str, Any]:
        """The normalised filters stored with a download and read by the database functions."""
        values: dict[str, Any] = {
            "decision": self.decision,
            "risk_type": self.risk_type,
            "severity": self.severity,
            "disagreements_only": True if self.disagreements_only else None,
            "repository_id": str(self.repository_id) if self.repository_id else None,
            "reviewer_id": str(self.reviewer_id) if self.reviewer_id else None,
            "decided_from": (
                datetime.combine(self.from_date, time.min, UTC).isoformat()
                if self.from_date
                else None
            ),
            # The last day that exists has no next day: no upper bound is the same thing.
            "decided_before": (
                datetime.combine(self.to_date + timedelta(days=1), time.min, UTC).isoformat()
                if self.to_date and self.to_date < date.max
                else None
            ),
        }
        return {key: value for key, value in values.items() if value is not None}


class TrainingSampleListItem(BaseModel):
    id: UUID
    review_id: UUID
    scan_run_id: UUID
    repository_id: UUID
    repository_full_name: str
    pr_number: int | None
    pr_url: str | None
    head_sha: str
    scanner_verdict: str | None
    decision: Decision
    risk_type_keys: list[str]
    risk_type_version: int
    severity: Severity
    reason_excerpt: str
    reviewer_id: UUID | None
    reviewer_name: str | None
    decided_at: datetime
    disagreement: list[Disagreement]
    complete: bool
    incomplete_reason: str | None
    excluded: bool
    revision: int
    file_count: int
    primary_path: str | None


class TrainingSampleList(BaseModel):
    items: list[TrainingSampleListItem]
    next_cursor: str | None


class TopRiskType(BaseModel):
    key: str
    name: str | None
    samples: int


class TrainingSummary(BaseModel):
    total: int
    safe: int
    risky: int
    disagreements: int
    incomplete: int
    excluded: int
    ready_for_fine_tuning: int
    top_risk_types: list[TopRiskType]


class TrainingFinding(BaseModel):
    model_config = ConfigDict(extra="allow")

    path: str
    line_start: int | None = None
    line_end: int | None = None
    rule_id: str | None = None
    severity: str | None = None
    level: str | None = None
    message: str | None = None
    evidence: str | None = None
    truncated: bool | None = None


class TrainingFile(BaseModel):
    id: UUID
    path: str
    sha256: str
    status: str
    detail: str | None
    size: int | None
    text: str | None
    """Plain text with invisible characters shown as code points. Never render it as markup."""
    text_omitted: bool
    """True when the text was left out of the answer to keep it small; read it from the file URL."""
    invisible_count: int
    hidden_text: str | None
    """Text hidden in Unicode tag characters, decoded."""
    findings: list[TrainingFinding]
    captured_at: datetime | None
    purged_at: datetime | None


class TrainingScannerResult(BaseModel):
    model_config = ConfigDict(extra="allow")

    verdict: str | None = None
    reasons: list[str] = []
    severity_counts: dict[str, int] = {}
    category_counts: dict[str, int] = {}
    scanner_version: str | None = None
    rulepack_version: str | None = None
    policy_source: str | None = None
    policy_version: str | None = None
    finding_count_total: int | None = None
    findings_truncated: bool | None = None
    completed_at: datetime | None = None


class TrainingRiskType(BaseModel):
    key: str
    name: str
    removed: bool


class TrainingAnswer(BaseModel):
    decision: Decision
    risk_types: list[TrainingRiskType]
    risk_type_version: int
    severity: Severity
    reason: str
    reviewer_id: UUID | None
    reviewer_name: str | None
    decided_at: datetime
    revision: int
    disagreement: list[Disagreement]


class TrainingHistoryEntry(BaseModel):
    id: int
    kind: Literal["captured", "edited", "excluded", "included", "text_purged"]
    revision: int | None
    actor_id: UUID | None
    actor_name: str | None
    details: dict[str, Any]
    created_at: datetime


class TrainingLinks(BaseModel):
    pr_url: str | None
    repository_id: UUID
    scan_run_id: UUID
    review_id: UUID


class TrainingSampleDetail(BaseModel):
    id: UUID
    repository_full_name: str
    pr_number: int | None
    head_sha: str
    workflow_path: str
    scanner: TrainingScannerResult
    answer: TrainingAnswer
    files: list[TrainingFile]
    other_findings: list[TrainingFinding]
    """Findings of the scan that name no file of this sample."""
    history: list[TrainingHistoryEntry]
    links: TrainingLinks
    complete: bool
    incomplete_reason: str | None
    excluded: bool
    excluded_by: UUID | None
    excluded_by_name: str | None
    excluded_at: datetime | None
    created_at: datetime
    updated_at: datetime


class TrainingDownloadEntry(BaseModel):
    id: UUID
    actor_id: UUID | None
    actor_name: str | None
    format: DownloadFormat
    filters: dict[str, Any]
    sample_count: int
    example_count: int
    status: Literal["started", "completed", "failed"]
    sent_samples: int | None
    sent_examples: int | None
    sent_bytes: int | None
    created_at: datetime
    finished_at: datetime | None


class TrainingDownloadList(BaseModel):
    items: list[TrainingDownloadEntry]
    next_cursor: str | None
