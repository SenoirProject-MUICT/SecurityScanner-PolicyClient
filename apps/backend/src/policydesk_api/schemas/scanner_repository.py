from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator


class ScannerProblem(BaseModel):
    code: str
    fix: str
    field: str | None = None
    links: dict[str, str] = {}


class ScannerJobFile(BaseModel):
    present: bool
    skills: list[str]
    knowledge: list[str]


class ScannerTrustChange(BaseModel):
    enabled: bool
    changed_by: UUID | None
    changed_by_name: str | None
    changed_at: datetime


class ScannerVersion(BaseModel):
    version: str
    pinned_sha: str
    is_default: bool


class ScannerSettings(BaseModel):
    workflow_path_override: str | None = None
    check_name: str | None = None
    artifact_name: str = "skillscan-record"
    trust_default_branch_only: bool = True
    trust_change: ScannerTrustChange | None = None
    versions: list[ScannerVersion] = []


class ScannerSettingsPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workflow_path_override: (
        Annotated[
            str, StringConstraints(pattern=r"^\.github/workflows/[A-Za-z0-9_. -]{1,200}\.ya?ml$")
        ]
        | None
    ) = None
    check_name: (
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
        | None
    ) = None
    trust_default_branch_only: bool = True

    @field_validator("check_name")
    @classmethod
    def valid_check_name(cls, name: str | None) -> str | None:
        if name is not None and not name.isprintable():
            raise ValueError("Use a printable GitHub job name.")
        return name


class ScannerRunSummary(BaseModel):
    provider_run_id: int
    run_attempt: int
    completed_at: datetime | None = None
    verdict: Literal["allow", "review", "block", "error", "nothing_to_scan"] | None = None


class ScannerConnectionStep(BaseModel):
    key: str
    state: Literal["passed", "failed", "pending", "skipped"]
    detail: str
    problem: ScannerProblem | None = None


class RepositoryScannerStatus(BaseModel):
    status: Literal["not_set_up", "detected_waiting", "active", "needs_attention"]
    checked_at: datetime | None = None
    default_branch: str | None = None
    workflow_path: str | None = None
    job_name: str | None = None
    pinned_sha: str | None = None
    scanner_version: str | None = None
    job_file: ScannerJobFile | None = None
    last_run: ScannerRunSummary | None = None
    problems: list[ScannerProblem] = []
    workflow_outdated: bool = Field(
        False,
        description="The pull request workflow cannot read Zentra's decision: offer to update it.",
    )


class ScannerConnectionResult(BaseModel):
    checked_at: datetime
    steps: list[ScannerConnectionStep]
