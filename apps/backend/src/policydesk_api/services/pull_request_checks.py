"""Read Actions progress and authorize on-demand logs for a workspace pull request."""

import math
import threading
import time
from collections import OrderedDict
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import lru_cache
from typing import cast

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.integrations.github import (
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    GitHubRateLimited,
    get_github_app,
)
from policydesk_api.integrations.github_actions import Actions
from policydesk_api.schemas.pull_request_checks import (
    CheckJob,
    CheckStep,
    PullRequestChecks,
    WorkflowRun,
)
from policydesk_api.services.pull_requests import Target, get_target

ACTIVE_TTL = 4
IDLE_TTL = 25
MAX_CACHED_CHECKS = 64


@dataclass
class InstallationReads:
    lock: threading.Lock = field(default_factory=threading.Lock)
    checks: OrderedDict[tuple, tuple[float, PullRequestChecks]] = field(default_factory=OrderedDict)
    retry_at: float = 0


@lru_cache(maxsize=128)
def _installation_reads(app: GitHubApp, installation_id: int) -> InstallationReads:
    return InstallationReads()


@contextmanager
def _read(actions: Actions) -> Generator[InstallationReads]:
    reads = _installation_reads(actions.app, actions.installation_id)
    with reads.lock:
        remaining = math.ceil(reads.retry_at - time.monotonic())
        if remaining > 0:
            raise _rate_limited(remaining)
        try:
            yield reads
        except GitHubRateLimited as error:
            reads.retry_at = time.monotonic() + error.retry_after
            raise _rate_limited(error.retry_after) from error
        except GitHubNotFound as error:
            raise HTTPException(
                status_code=404, detail="This resource is unavailable on GitHub."
            ) from error
        except (GitHubError, KeyError, TypeError, ValueError) as error:
            raise HTTPException(
                status_code=502, detail="GitHub Actions could not be read."
            ) from error


def _rate_limited(seconds: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail="GitHub is rate limiting this installation. Try again later.",
        headers={"Retry-After": str(seconds)},
    )


def _actions(target: Target) -> Actions:
    return Actions(
        get_github_app(), target.connection["installation_id"], target.repository_row["full_name"]
    )


def _head_sha(actions: Actions, target: Target) -> str:
    pr = actions.app.get_pull_request(
        actions.installation_id, actions.repository, target.row["number"]
    )
    if not pr.head_sha:
        raise GitHubError("GitHub did not return the current pull request head.")
    return pr.head_sha


def get_checks(user: AuthenticatedUser, workspace_id: str, request_id: str) -> PullRequestChecks:
    target = get_target(user, workspace_id, request_id)
    actions = _actions(target)
    settings = (
        user.supabase.table("repository_scanner_settings")
        .select("workflow_path_override,detected_workflow_path,check_name")
        .eq("repository_id", target.repository_row["id"])
        .limit(1)
        .execute()
        .data
    )
    config = cast(dict[str, str | None], settings[0]) if settings else {}
    workflow = config.get("workflow_path_override") or config.get("detected_workflow_path")
    check_name = config.get("check_name")
    # Including the locally imported SHA invalidates the cached result as soon as a push is synced.
    key = (workspace_id, request_id, target.row["head_sha"], workflow, check_name)
    with _read(actions) as reads:
        cached = reads.checks.get(key)
        if cached and cached[0] > time.monotonic():
            reads.checks.move_to_end(key)
            return cached[1]
        head_sha = _head_sha(actions, target)
        snapshot = _checks(actions, head_sha, workflow, check_name)
        active = any(
            run.status != "completed" or any(job.status != "completed" for job in run.jobs)
            for run in snapshot.runs
        )
        reads.checks[key] = (time.monotonic() + (ACTIVE_TTL if active else IDLE_TTL), snapshot)
        reads.checks.move_to_end(key)
        if len(reads.checks) > MAX_CACHED_CHECKS:
            reads.checks.popitem(last=False)
        return snapshot


def _checks(
    actions: Actions, sha: str, workflow: str | None, check_name: str | None
) -> PullRequestChecks:
    runs = []
    job_names_by_path: dict[str, frozenset[str]] = {}
    now = datetime.now(UTC)
    for run in actions.workflow_runs(sha):
        run_id = int(run["id"])
        path = (run.get("path") or "").partition("@")[0]
        if path not in job_names_by_path:
            job_names_by_path[path] = actions.scanner_job_names(path, sha)
        names = job_names_by_path[path]
        if check_name and (not workflow or path == workflow):
            names = names | {check_name}
        jobs = []
        for job in actions.paginate(f"/actions/runs/{run_id}/jobs", "jobs", filter="all"):
            job_id = int(job["id"])
            jobs.append(
                CheckJob(
                    id=job_id,
                    html_url=_job_url(actions, run_id, job_id),
                    is_scanner=any(
                        job["name"] == name or job["name"].startswith(f"{name} (") for name in names
                    ),
                    steps=[
                        CheckStep(number=step["number"], **_progress(step, now))
                        for step in job.get("steps") or []
                    ],
                    **_progress(job, now),
                )
            )
        run_progress = {
            **run,
            "started_at": run.get("run_started_at"),
            "completed_at": run.get("updated_at") if run["status"] == "completed" else None,
        }
        runs.append(
            WorkflowRun(
                id=run_id,
                html_url=f"{actions.app.web_url}/{actions.repository}/actions/runs/{run_id}",
                run_attempt=run.get("run_attempt") or 1,
                jobs=jobs,
                **_progress(run_progress, now),
            )
        )
    return PullRequestChecks(head_sha=sha, runs=runs)


def _progress(data: dict, now: datetime) -> dict:
    start = datetime.fromisoformat(data["started_at"]) if data.get("started_at") else None
    end = datetime.fromisoformat(data["completed_at"]) if data.get("completed_at") else None
    duration_end = end or (now if data["status"] == "in_progress" else None)
    return {
        "name": data["name"],
        "status": data["status"],
        "conclusion": data.get("conclusion"),
        "started_at": start,
        "completed_at": end,
        "duration_seconds": max(0, int((duration_end - start).total_seconds()))
        if start and duration_end
        else None,
    }


def _job_url(actions: Actions, run_id: int, job_id: int) -> str:
    return f"{actions.app.web_url}/{actions.repository}/actions/runs/{run_id}/job/{job_id}"


def get_job_log(
    user: AuthenticatedUser, workspace_id: str, request_id: str, job_id: int
) -> tuple[str, bool, str]:
    target = get_target(user, workspace_id, request_id)
    actions = _actions(target)
    with _read(actions):
        head_sha = _head_sha(actions, target)
        job = actions.get(f"/actions/jobs/{job_id}")
        if job["head_sha"] != head_sha:
            raise HTTPException(
                status_code=404, detail="This job was not found on the pull request head."
            )
        if job["status"] != "completed":
            raise HTTPException(
                status_code=409,
                detail="The job log is not available yet. Wait for the job to finish.",
            )
        url = _job_url(actions, int(job["run_id"]), job_id)
        text, truncated = actions.job_log(job_id)
        return text, truncated, url
