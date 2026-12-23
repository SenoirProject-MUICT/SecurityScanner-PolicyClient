from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, computed_field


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
        if self.advisory_reason == "workflow_changed":
            return (
                f"This PR changed the scanner workflow ({self.workflow_path}). "
                "Future runs can be trusted after the workflow change is merged to the default branch."
            )
        if self.advisory_reason == "fork":
            return "This PR comes from a fork. GitHub restricts access to the scanner's secret on fork PRs."
        if self.advisory_reason == "workflow_only_on_branch":
            return (
                "The scanner workflow exists on the PR branch only. Add it to the default branch."
            )
        if self.advisory_reason == "workflow_unverified_dependencies":
            return "The scanner workflow has dependencies that could not be verified."
        return None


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
