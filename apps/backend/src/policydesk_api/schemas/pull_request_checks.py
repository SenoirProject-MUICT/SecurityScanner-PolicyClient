from datetime import datetime

from pydantic import BaseModel


class CheckProgress(BaseModel):
    name: str
    status: str
    conclusion: str | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    duration_seconds: int | None = None


class CheckStep(CheckProgress):
    number: int


class CheckJob(CheckProgress):
    id: int
    html_url: str
    is_scanner: bool
    steps: list[CheckStep]


class WorkflowRun(CheckProgress):
    id: int
    html_url: str
    run_attempt: int
    jobs: list[CheckJob]


class PullRequestChecks(BaseModel):
    head_sha: str
    runs: list[WorkflowRun]
