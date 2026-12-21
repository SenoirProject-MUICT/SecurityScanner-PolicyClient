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
from policydesk_api.services import github_cooldown
from policydesk_api.schemas.scanner_repository import ScannerConnectionResult
from policydesk_api.services.pull_requests import Target, get_target

ACTIVE_TTL = 4
IDLE_TTL = 25
MAX_CACHED_CHECKS = 64
# Log downloads are slow and large, so only a few may run at once. More are refused straight away
# instead of waiting, because a waiting request would hold one of the server's worker threads.
LOG_INSTALLATION_LIMIT = 4
LOG_USER_LIMIT = 2
# Across all installations, so the threads parked on GitHub stay well below the worker pool (40):
# at most 20 + 8 here, however many installations send requests.
LOG_GLOBAL_LIMIT = 8
CHECKS_GLOBAL_LIMIT = 20
LOG_RETRY_AFTER = 5
# Reading checks is slower for big pull requests, and every waiting request holds a worker thread.
# So only a few reads run at once per installation, and only a few requests wait on one read.
CHECKS_INSTALLATION_LIMIT = 4
MAX_FLIGHT_WAITERS = 2
CHECKS_RETRY_AFTER = 2
# A request that shares another request's read gives up waiting after this long.
FLIGHT_WAIT_SECONDS = 35


class _Flight:
    """One checks read in progress; other requests for the same pull request wait for its result."""

    def __init__(self) -> None:
        self.done = threading.Event()
        self.waiters = 0
        self.result: PullRequestChecks | None = None
        self.error: BaseException | None = None


class _Budget:
    """A count of worker threads parked on GitHub across every installation."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._used = 0

    @contextmanager
    def take(self, limit: int, retry_after: int) -> Generator[None]:
        with self._lock:
            if self._used >= limit:
                raise _busy(retry_after)
            self._used += 1
        try:
            yield
        finally:
            with self._lock:
                self._used -= 1


_checks_threads = _Budget()
_log_threads = _Budget()


@dataclass
class InstallationReads:
    """Shared state of one installation. `lock` guards this bookkeeping only, never GitHub I/O."""

    lock: threading.Lock = field(default_factory=threading.Lock)
    checks: OrderedDict[tuple, tuple[float, PullRequestChecks]] = field(default_factory=OrderedDict)
    retry_at: float = 0
    flights: dict[tuple, _Flight] = field(default_factory=dict)
    scanner_flights: set[tuple] = field(default_factory=set)
    scanner_connections: OrderedDict[tuple, tuple[float, ScannerConnectionResult]] = field(
        default_factory=OrderedDict
    )
    log_downloads: int = 0
    log_downloads_by_user: dict[str, int] = field(default_factory=dict)


@lru_cache(maxsize=128)
def _installation_reads(app: GitHubApp, installation_id: int) -> InstallationReads:
    return InstallationReads()


@contextmanager
def _read(actions: Actions) -> Generator[InstallationReads]:
    reads = _installation_reads(actions.app, actions.installation_id)
    with reads.lock:
        remaining = math.ceil(reads.retry_at - time.monotonic())
    if remaining <= 0:
        # Another process (the capture job, another worker) may have been rate limited.
        remaining = github_cooldown.remaining(actions.installation_id)
    if remaining > 0:
        raise _rate_limited(remaining)
    try:
        # GitHub is called here, outside the lock.
        yield reads
    except GitHubRateLimited as error:
        with reads.lock:
            reads.retry_at = max(reads.retry_at, time.monotonic() + error.retry_after)
        github_cooldown.start(actions.installation_id, error.retry_after)
        raise _rate_limited(error.retry_after) from error
    except GitHubNotFound as error:
        raise HTTPException(
            status_code=404, detail="This resource is unavailable on GitHub."
        ) from error
    except (GitHubError, KeyError, TypeError, ValueError) as error:
        raise HTTPException(status_code=502, detail="GitHub Actions could not be read.") from error


@contextmanager
def _log_slot(reads: InstallationReads, user_id: str) -> Generator[None]:
    with reads.lock:
        user_downloads = reads.log_downloads_by_user.get(user_id, 0)
        if reads.log_downloads >= LOG_INSTALLATION_LIMIT or user_downloads >= LOG_USER_LIMIT:
            raise HTTPException(
                status_code=429,
                detail="Too many job logs are downloading. Try again in a few seconds.",
                headers={"Retry-After": str(LOG_RETRY_AFTER)},
            )
        reads.log_downloads += 1
        reads.log_downloads_by_user[user_id] = user_downloads + 1
    try:
        yield
    finally:
        with reads.lock:
            reads.log_downloads -= 1
            if reads.log_downloads_by_user[user_id] <= 1:
                del reads.log_downloads_by_user[user_id]
            else:
                reads.log_downloads_by_user[user_id] -= 1


def _busy(seconds: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail="Too many requests are reading GitHub right now. Try again in a few seconds.",
        headers={"Retry-After": str(seconds)},
    )


def _rate_limited(seconds: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail="GitHub is rate limiting this installation. Try again later.",
        headers={"Retry-After": str(seconds)},
    )


@contextmanager
def scanner_read(actions: Actions, key: tuple) -> Generator[InstallationReads]:
    """Share the installation cooldown and check read limits with scanner diagnostics."""
    with _read(actions) as reads, _checks_threads.take(CHECKS_GLOBAL_LIMIT, CHECKS_RETRY_AFTER):
        with reads.lock:
            if (
                key in reads.scanner_flights
                or len(reads.flights) + len(reads.scanner_flights) >= CHECKS_INSTALLATION_LIMIT
            ):
                raise _busy(CHECKS_RETRY_AFTER)
            reads.scanner_flights.add(key)
        try:
            yield reads
        finally:
            with reads.lock:
                reads.scanner_flights.remove(key)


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
        .select("workflow_path_override,detected_workflow_path,check_name,detected_check_name")
        .eq("repository_id", target.repository_row["id"])
        .limit(1)
        .execute()
        .data
    )
    config = cast(dict[str, str | None], settings[0]) if settings else {}
    workflow = config.get("workflow_path_override") or config.get("detected_workflow_path")
    check_name = config.get("check_name") or config.get("detected_check_name")
    # Including the locally imported SHA invalidates the cached result as soon as a push is synced.
    key = (workspace_id, request_id, target.row["head_sha"], workflow, check_name)
    with _read(actions) as reads:
        with reads.lock:
            cached = reads.checks.get(key)
            if cached and cached[0] > time.monotonic():
                reads.checks.move_to_end(key)
                return cached[1]
        with _checks_threads.take(CHECKS_GLOBAL_LIMIT, CHECKS_RETRY_AFTER):
            return _shared_read(reads, key, actions, target, workflow, check_name)


def _shared_read(
    reads: InstallationReads,
    key: tuple,
    actions: Actions,
    target: Target,
    workflow: str | None,
    check_name: str | None,
) -> PullRequestChecks:
    """Read the checks once for all requests that ask for this pull request at the same time."""
    with reads.lock:
        # A leader may have cached its snapshot and left since this request saw a cache miss.
        cached = reads.checks.get(key)
        if cached and cached[0] > time.monotonic():
            reads.checks.move_to_end(key)
            return cached[1]
        flight = reads.flights.get(key)
        leader = flight is None
        if flight is None:
            if len(reads.flights) + len(reads.scanner_flights) >= CHECKS_INSTALLATION_LIMIT:
                raise _busy(CHECKS_RETRY_AFTER)
            flight = reads.flights[key] = _Flight()
        elif flight.waiters >= MAX_FLIGHT_WAITERS:
            raise _busy(CHECKS_RETRY_AFTER)
        else:
            flight.waiters += 1
    if not leader:
        finished = flight.done.wait(FLIGHT_WAIT_SECONDS)
        with reads.lock:
            flight.waiters -= 1
        if not finished:
            raise _busy(CHECKS_RETRY_AFTER)
        if flight.error:
            raise flight.error
        return cast(PullRequestChecks, flight.result)
    try:
        snapshot = _checks(actions, _head_sha(actions, target), workflow, check_name)
        active = any(
            run.status != "completed" or any(job.status != "completed" for job in run.jobs)
            for run in snapshot.runs
        )
        with reads.lock:
            reads.checks[key] = (
                time.monotonic() + (ACTIVE_TTL if active else IDLE_TTL),
                snapshot,
            )
            reads.checks.move_to_end(key)
            if len(reads.checks) > MAX_CACHED_CHECKS:
                reads.checks.popitem(last=False)
        flight.result = snapshot
        return snapshot
    except BaseException as error:
        flight.error = error
        raise
    finally:
        with reads.lock:
            del reads.flights[key]
        flight.done.set()


def _checks(
    actions: Actions, sha: str, workflow: str | None, check_name: str | None
) -> PullRequestChecks:
    runs = []
    job_names_by_path: dict[str, frozenset[str]] = {}
    now = datetime.now(UTC)
    github_runs, too_many_runs = actions.workflow_runs(sha)
    for run in github_runs:
        run_id = int(run["id"])
        path = (run.get("path") or "").partition("@")[0]
        if path not in job_names_by_path:
            job_names_by_path[path] = actions.scanner_job_names(path, sha)
        names = job_names_by_path[path]
        if check_name and (not workflow or path == workflow):
            names = names | {check_name}
        jobs = []
        github_jobs, too_many_jobs = actions.run_jobs(run_id)
        for job in github_jobs:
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
        # GitHub allows a run without a name (display_title always exists) or without a status.
        status = run.get("status") or "unknown"
        run_progress = {
            **run,
            "name": run.get("name") or run.get("display_title") or "Workflow run",
            "status": status,
            "started_at": run.get("run_started_at"),
            "completed_at": run.get("updated_at") if status == "completed" else None,
        }
        runs.append(
            WorkflowRun(
                id=run_id,
                html_url=f"{actions.app.web_url}/{actions.repository}/actions/runs/{run_id}",
                run_attempt=run.get("run_attempt") or 1,
                jobs=jobs,
                too_many_jobs=too_many_jobs,
                **_progress(run_progress, now),
            )
        )
    return PullRequestChecks(head_sha=sha, runs=runs, too_many_runs=too_many_runs)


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
    with _read(actions) as reads:
        # Held from before the first GitHub call, so the slow metadata reads are bounded too.
        with _log_threads.take(LOG_GLOBAL_LIMIT, LOG_RETRY_AFTER):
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
            with _log_slot(reads, user.id):
                text, truncated = actions.job_log(job_id)
            return text, truncated, url
