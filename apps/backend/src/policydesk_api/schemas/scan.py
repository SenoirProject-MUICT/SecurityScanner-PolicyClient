from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel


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
