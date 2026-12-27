from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from policydesk_api.schemas.scan_reviews import Decision, ReviewStatus, Severity

PullRequestState = Literal["open", "closed", "merged"]


class PullRequestSearchResult(BaseModel):
    id: UUID
    repository_id: UUID
    repository_full_name: str
    number: int
    title: str
    state: PullRequestState
    is_draft: bool
    updated_at: datetime


class SecurityReviewSearchResult(BaseModel):
    id: UUID
    repository_id: UUID
    repository_full_name: str
    pr_number: int | None
    title: str | None
    status: ReviewStatus
    decision: Decision | None
    severity: Severity | None
    suggested_severity: Severity | None
    created_at: datetime
    repository_disconnected_at: datetime | None


class SearchResults(BaseModel):
    pull_requests: list[PullRequestSearchResult]
    reviews: list[SecurityReviewSearchResult]
