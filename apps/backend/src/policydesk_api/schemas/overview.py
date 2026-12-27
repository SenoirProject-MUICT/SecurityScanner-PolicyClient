"""Response models for the Overview endpoints."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from policydesk_api.schemas.scanner_repository import RepositoryScannerStatus

BucketUnit = Literal["hour", "day", "week", "month"]
ScanVerdict = Literal["allow", "review", "block", "error", "nothing_to_scan"]


class SeverityTotals(BaseModel):
    critical: int = 0
    high: int = 0
    medium: int = 0
    low: int = 0
    info: int = 0


class VerdictCounts(BaseModel):
    allow: int = 0
    review: int = 0
    block: int = 0
    error: int = 0
    nothing_to_scan: int = 0


class ReviewWaitSample(BaseModel):
    review_id: UUID
    repository_id: UUID
    repository_name: str
    pr_number: int | None
    pr_title: str | None
    suggested_severity: str | None
    started_at: datetime


class ReviewsNeed(BaseModel):
    count: int
    oldest_started_at: datetime | None
    oldest_days: int | None
    sample: ReviewWaitSample | None = None


class ScannerNeedItem(BaseModel):
    repository_id: UUID
    repository_name: str
    problem_code: str | None = None


class ScannerNeed(BaseModel):
    count: int
    items: list[ScannerNeedItem] = Field(default_factory=list)


class PullRequestNeedItem(BaseModel):
    merge_request_id: UUID
    scan_run_id: UUID
    repository_id: UUID
    repository_name: str
    pr_number: int
    pr_title: str


class PullRequestNeed(BaseModel):
    count: int
    items: list[PullRequestNeedItem] = Field(default_factory=list)


class ApprovePolicyItem(BaseModel):
    id: UUID
    name: str
    submitted_at: datetime


class ApproveNeed(BaseModel):
    count: int
    oldest_submitted_at: datetime | None
    oldest_days: int | None
    items: list[ApprovePolicyItem] = Field(default_factory=list)


class EndingPolicyItem(BaseModel):
    id: UUID
    name: str
    effective_until: str


class EndingNeed(BaseModel):
    count: int
    items: list[EndingPolicyItem] = Field(default_factory=list)


class DraftPolicyItem(BaseModel):
    id: UUID
    name: str
    updated_at: datetime


class DraftNeed(BaseModel):
    count: int
    items: list[DraftPolicyItem] = Field(default_factory=list)


class InviteNeedItem(BaseModel):
    id: UUID
    email: str | None
    created_at: datetime
    age_days: int


class InviteNeed(BaseModel):
    count: int
    items: list[InviteNeedItem] = Field(default_factory=list)


class OverviewNeeds(BaseModel):
    reviews: ReviewsNeed | None = None
    scanner: ScannerNeed
    blocked: PullRequestNeed
    failed: PullRequestNeed
    approve: ApproveNeed | None = None
    ending: EndingNeed
    drafts: DraftNeed | None = None
    invites: InviteNeed | None = None


class ReviewAgeBuckets(BaseModel):
    under_1_day: int = 0
    days_1_to_2: int = 0
    days_3_to_6: int = 0
    days_7_or_more: int = 0


class ReviewsWaiting(BaseModel):
    total: int
    oldest_started_at: datetime | None = None
    oldest_days: int | None = None
    buckets: ReviewAgeBuckets


class OverviewRepository(BaseModel):
    id: UUID
    name: str
    full_name: str
    html_url: str
    default_branch: str
    scanner: RepositoryScannerStatus
    open_pr_findings: SeverityTotals | None = None


class OverviewNow(BaseModel):
    generated_at: datetime
    workspace_started_at: datetime
    audit_started_at: datetime | None = None
    time_zone: str
    needs: OverviewNeeds
    reviews_waiting: ReviewsWaiting | None = None
    repositories: list[OverviewRepository] = Field(default_factory=list)


class DateSpan(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    from_date: str = Field(alias="from", serialization_alias="from")
    to: str


class OverviewRangeInfo(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    from_date: str = Field(alias="from", serialization_alias="from")
    to: str
    time_zone: str
    days: int
    unit: BucketUnit
    workspace_started_at: datetime
    workspace_started_date: str
    effective_from: str | None
    before_workspace_start: bool
    cut_at_workspace_start: bool
    previous: DateSpan | None = None


class ScanBucket(BaseModel):
    start: str
    end: str
    hour: int | None = None
    total: int = 0
    counts: VerdictCounts = Field(default_factory=VerdictCounts)


class RecentScanItem(BaseModel):
    id: UUID
    repository_id: UUID
    repository_name: str
    pr_number: int | None = None
    pr_title: str | None = None
    head_sha: str
    verdict: ScanVerdict
    completed_at: datetime
    finding_count_total: int | None = None
    severity_counts: dict[str, int] = Field(default_factory=dict)


class PreviousScanTotals(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    from_date: str = Field(alias="from", serialization_alias="from")
    to: str
    total: int
    counts: VerdictCounts
    untrusted_count: int


class OverviewScans(BaseModel):
    total: int
    counts: VerdictCounts
    untrusted_count: int
    buckets: list[ScanBucket] = Field(default_factory=list)
    recent: list[RecentScanItem] = Field(default_factory=list)
    previous: PreviousScanTotals | None = None


class ImportantChangeItem(BaseModel):
    id: str
    occurred_at: datetime
    action: str
    category: str
    actor_name: str
    target_type: str
    target_id: str | None = None
    target_label: str = ""
    details: dict[str, Any] = Field(default_factory=dict)


class ImportantChangesBlock(BaseModel):
    audit_started_at: datetime | None = None
    kept_since_date: str | None = None
    not_kept_in_range: bool = False
    partially_kept: bool = False
    items: list[ImportantChangeItem] = Field(default_factory=list)


class PolicyChangeItem(BaseModel):
    id: UUID
    policy_id: UUID
    policy_name: str
    policy_version: int
    action: str
    actor_name: str
    occurred_at: datetime


class OverviewDates(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    range: OverviewRangeInfo
    scans: OverviewScans
    important_changes: ImportantChangesBlock | None = None
    policy_changes: list[PolicyChangeItem] = Field(default_factory=list)
