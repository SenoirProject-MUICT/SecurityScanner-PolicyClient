from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, computed_field

from policydesk_api.schemas.overview import (
    OverviewRangeInfo,
    OverviewScans,
    SeverityTotals,
    VerdictCounts,
)
from policydesk_api.schemas.scan_reviews import Decision, Severity

DisconnectedReason = Literal["account_disconnected", "repository_removed"]
# Scans whose review is waiting (on hold while the repository is disconnected) or was decided.
ReviewOutcomeFilter = Literal["open", "completed"]


def advisory_text(reason: str | None, workflow_path: str) -> str | None:
    """Why a result is advisory only, in the words the page shows."""
    if reason == "workflow_changed":
        return (
            f"This PR changed the scanner workflow ({workflow_path}). "
            "Future runs can be trusted after the workflow change is merged to the default branch."
        )
    if reason == "fork":
        return "This PR comes from a fork. GitHub restricts access to the scanner's secret on fork PRs."
    if reason == "workflow_only_on_branch":
        return "The scanner workflow exists on the PR branch only. Add it to the default branch."
    if reason == "workflow_unverified_dependencies":
        return "The scanner workflow has dependencies that could not be verified."
    return None


class ScanRun(BaseModel):
    id: UUID
    repository_id: UUID
    merge_request_id: UUID | None
    provider_run_id: int
    run_attempt: int
    pr_number: int | None
    head_sha: str
    base_sha: str | None
    workflow_path: str
    check_run_id: int | None
    status: Literal["scanning", "completed"]
    authority: Literal["trusted", "advisory"]
    advisory_reason: (
        Literal[
            "workflow_changed",
            "fork",
            "workflow_only_on_branch",
            "base_changed",
            "opened_after_scan",
            "trust_off",
            "workflow_unverified_dependencies",
        ]
        | None
    )
    verdict: Literal["allow", "review", "block", "error", "nothing_to_scan"] | None
    reasons: list[str]
    severity_counts: dict[str, int]
    category_counts: dict[str, int]
    finding_count_total: int | None
    findings_truncated: bool
    scanner_version: str | None
    rulepack_version: str | None
    policy_source: str | None
    policy_version: str | None
    policy_hash: str | None
    content_hash: str | None
    created_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    superseded_at: datetime | None
    is_current_trusted: bool
    trust_changed_by_name: str | None = None
    trust_changed_at: datetime | None = None

    @computed_field
    @property
    def advisory_reason_text(self) -> str | None:
        if self.advisory_reason == "trust_off":
            if self.trust_changed_at:
                actor = self.trust_changed_by_name or "a workspace administrator"
                date = self.trust_changed_at.date().isoformat()
                return f"Trust checks were turned off for this repository by {actor} on {date}."
            return "Trust checks were turned off for this repository."
        return advisory_text(self.advisory_reason, self.workflow_path)


class PullRequestScan(ScanRun):
    """A scan as the pull request's page lists it."""

    blocked_before: bool = Field(
        default=False, description="An earlier scan of this same commit was blocked."
    )
    requested_by_name: str | None = Field(
        default=None, description='Who asked for this attempt with "Scan again".'
    )


class ScanOutcome(BaseModel):
    """What a scan's review came to. A null decision means nobody has decided it yet."""

    review_id: UUID
    decision: Decision | None
    severity: Severity | None
    suggested_severity: Severity | None
    risk_type_keys: list[str]
    assignee_id: UUID | None
    decided_by: UUID | None
    decided_at: datetime | None


class RepositoryScan(ScanRun):
    """A scan as it is listed in its repository's history."""

    pr_title: str | None
    review: ScanOutcome | None = Field(
        description="Null when the scan has no review, and for people who may not see reviews."
    )


class ScanRepository(BaseModel):
    id: UUID
    name: str
    full_name: str
    account_login: str | None
    disconnected_at: datetime | None
    disconnected_reason: DisconnectedReason | None


class ScanDetail(RepositoryScan):
    repository: ScanRepository


class RepositoryScanCounts(BaseModel):
    """Totals for the history's filter. The review totals are null for reviewers."""

    total: int
    open: int | None
    completed: int | None


class DisconnectedRepository(BaseModel):
    """A repository Zentra can no longer read, and how much it kept about it."""

    id: UUID
    name: str
    full_name: str
    account_login: str | None
    disconnected_at: datetime
    disconnected_reason: DisconnectedReason | None
    scan_count: int
    review_count: int | None = Field(description="Null for people who may not see reviews.")
    open_review_count: int | None = Field(
        description="Reviews on hold until the repository returns. Null for reviewers."
    )


class ScanFinding(BaseModel):
    path: str
    line_start: int
    line_end: int
    rule_id: str
    severity: str
    level: str | None
    message: str
    evidence: str | None
    truncated: bool


class ScanFile(BaseModel):
    path: str
    sha256: str


class SeverityBucket(BaseModel):
    start: str
    end: str
    hour: int | None = None
    total: int = 0
    counts: SeverityTotals = Field(default_factory=SeverityTotals)


class PreviousSeverityTotals(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    from_date: str = Field(alias="from", serialization_alias="from")
    to: str
    total: int
    counts: SeverityTotals


class ScanTrendsSeverity(BaseModel):
    total: int
    counts: SeverityTotals
    buckets: list[SeverityBucket] = Field(default_factory=list)
    previous: PreviousSeverityTotals | None = None


class RiskTypeTrendItem(BaseModel):
    key: str
    count: int
    finding_count: int
    previous_count: int | None = None
    previous_finding_count: int | None = None


class RiskTypeBucket(BaseModel):
    start: str
    end: str
    hour: int | None = None
    counts: dict[str, int] = Field(default_factory=dict)


class ScanTrendsRiskTypes(BaseModel):
    items: list[RiskTypeTrendItem] = Field(default_factory=list)
    buckets: list[RiskTypeBucket] = Field(default_factory=list)


class RepositoryTrendItem(BaseModel):
    repository_id: UUID
    repository_name: str
    disconnected: bool
    total: int
    counts: VerdictCounts


class ReviewOutcomeCounts(BaseModel):
    safe: int = 0
    open: int = 0
    risky: int = 0


class ReviewTrendBucket(BaseModel):
    start: str
    end: str
    hour: int | None = None
    total: int = 0
    counts: ReviewOutcomeCounts = Field(default_factory=ReviewOutcomeCounts)


class ScanTrendsReviews(BaseModel):
    total: int
    counts: ReviewOutcomeCounts
    median_wait_seconds: int | None = None
    buckets: list[ReviewTrendBucket] = Field(default_factory=list)


class ScanTrends(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    range: OverviewRangeInfo
    repository_ids: list[UUID] = Field(default_factory=list)
    results: OverviewScans
    severity: ScanTrendsSeverity
    risk_types: ScanTrendsRiskTypes
    repositories: list[RepositoryTrendItem] = Field(default_factory=list)
    reviews: ScanTrendsReviews | None = None
