"""Fetches and verifies the files of training samples, and purges expired file text.

File text is sensitive: it is held only in local variables and sent straight to the database.
Nothing here logs file paths, text, or exception messages.
"""

import hashlib
import logging
import time
from collections.abc import Callable

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubError,
    GitHubRateLimited,
    get_github_app,
)
from policydesk_api.integrations.github_contents import MAX_FILE_BYTES, FileTooLarge, GitHubContents
from policydesk_api.repositories import repository_integrations
from policydesk_api.repositories import training as repository
from policydesk_api.services import github_cooldown

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 8
LEASE_SECONDS = 300
JOBS_PER_CLAIM = 10
RUN_SECONDS = 50
RETRY_BASE_SECONDS = 60
RETRY_MAX_SECONDS = 3600
PURGE_BATCH = 1000
MAX_PURGE_BATCHES = 100

ContentsFor = Callable[[dict, dict], GitHubContents]

# The run budget is measured with this clock (replaced in tests).
_clock = time.monotonic


def verify_file(content: bytes | None, expected_sha256: str) -> tuple[str, str | None]:
    """Return the capture status and the text to store. Text is returned only if it is verified."""
    if content is None:
        return "missing", None
    if len(content) > MAX_FILE_BYTES:
        return "too_large", None
    if hashlib.sha256(content).hexdigest() != expected_sha256:
        return "mismatch", None
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError:
        return "not_text", None
    if "\x00" in text:
        return "not_text", None
    return "stored", text


def github_contents(connection: dict, repo: dict) -> GitHubContents:
    app = get_github_app()
    # The same repository-scoped, read-only token the scan import uses.
    repository_id = repo["provider_repository_id"]
    token = app.scanner_installation_token(connection["installation_id"], repository_id)
    return GitHubContents(app, token, repository_id)


class _Unavailable(Exception):
    def __init__(self, reason: str) -> None:
        self.reason = reason


class _Retry(Exception):
    """Try again later. `refund` gives the attempt back when the job itself did nothing wrong."""

    def __init__(self, seconds: int, reason: str, refund: bool = False) -> None:
        self.seconds, self.reason, self.refund = seconds, reason, refund


class _Paused(Exception):
    """The run budget is used up; the job continues in the next run."""


def _backoff(attempts: int) -> int:
    return min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** max(0, attempts - 1))


def _capture_files(
    admin, job: dict, target: dict, contents_for: ContentsFor | None, deadline: float
) -> None:
    repo = repository_integrations.get_repository_row(
        admin, target["repository_id"], target["workspace_id"]
    )
    if not repo or not repo.get("is_linked"):
        raise _Unavailable("repository_unavailable")
    connection = repository_integrations.get_connection_row(
        admin, repo["connection_id"], target["workspace_id"]
    )
    if not connection:
        raise _Unavailable("repository_unavailable")
    if connection["status"] != "active" or connection.get("paused_at") is not None:
        raise _Retry(_backoff(job["attempts"]), "connection_inactive")

    installation_id = connection["installation_id"]
    # Recorded by any process: the API's checks reads or an earlier run of this job.
    remaining = github_cooldown.remaining(installation_id)
    if remaining > 0:
        raise _Retry(remaining, "rate_limited", refund=True)
    try:
        client = (contents_for or github_contents)(connection, repo)
        for file in repository.list_pending_files(admin, job["sample_id"]):
            if _clock() >= deadline:
                raise _Paused
            status, text, detail = _read_file(client, file, target["head_sha"])
            repository.store_file(
                admin, job["sample_id"], job["lease_token"], file["path"], status, text, detail
            )
    except GitHubRateLimited as error:
        github_cooldown.start(installation_id, error.retry_after)
        raise _Retry(max(error.retry_after, _backoff(job["attempts"])), "rate_limited") from None
    except GitHubError:
        raise _Retry(_backoff(job["attempts"]), "github_error") from None


def _read_file(client, file: dict, ref: str) -> tuple[str, str | None, str | None]:
    try:
        content = client.read(file["path"], ref)
    except FileTooLarge:
        return "too_large", None, None
    except GitHubAccessDenied:
        return "unavailable", None, "access_denied"
    status, text = verify_file(content, file["sha256"])
    return status, text, None


def _run_job(admin, job: dict, contents_for: ContentsFor | None, deadline: float) -> bool:
    """Run one job. Returns False if the run budget paused it before it finished."""
    sample_id, token = job["sample_id"], job["lease_token"]
    target = repository.get_sample_target(admin, sample_id)
    try:
        if not target:
            raise _Unavailable("sample_removed")
        _capture_files(admin, job, target, contents_for, deadline)
    except _Unavailable as unavailable:
        repository.abandon_job(admin, sample_id, token, unavailable.reason)
        return True
    except _Paused:
        _release(admin, job)
        return False
    except _Retry as retry:
        _retry_or_abandon(admin, job, retry.seconds, retry.reason, retry.refund)
        return True
    except Exception as error:
        # The message is not logged: it could contain file text.
        logger.warning(
            "Training capture failed sample_id=%s error_type=%s", sample_id, type(error).__name__
        )
        _retry_or_abandon(admin, job, _backoff(job["attempts"]), "unexpected_error", False)
        return True
    repository.finish_job(admin, sample_id, token, None, None)
    return True


def _release(admin, job: dict) -> None:
    """Hand a claimed job back, due at once, without counting an attempt."""
    repository.finish_job(admin, job["sample_id"], job["lease_token"], 0, "paused", refund=True)


def _release_all(admin, jobs: list[dict]) -> None:
    for job in jobs:
        _release(admin, job)


def _retry_or_abandon(admin, job: dict, seconds: int, reason: str, refund: bool) -> None:
    if job["attempts"] >= MAX_ATTEMPTS and not refund:
        logger.warning(
            "Training capture gave up sample_id=%s attempts=%s reason=%s",
            job["sample_id"],
            job["attempts"],
            reason,
        )
        repository.abandon_job(admin, job["sample_id"], job["lease_token"], "retries_exhausted")
        return
    repository.finish_job(
        admin, job["sample_id"], job["lease_token"], seconds, reason, refund=refund
    )


def process_jobs(
    limit: int = JOBS_PER_CLAIM,
    *,
    workspace_id: str | None = None,
    contents_for: ContentsFor | None = None,
    run_seconds: float = RUN_SECONDS,
) -> int:
    """Fetch the files of due samples within a time budget, checked between files and jobs.

    Jobs are claimed with a lease, so overlapping runs are safe. Work that the budget cuts short
    is handed back without counting an attempt.
    """
    admin = get_admin_client()
    deadline = _clock() + run_seconds
    handled = 0
    while _clock() < deadline:
        jobs = repository.claim_jobs(admin, limit, LEASE_SECONDS, workspace_id)
        if not jobs:
            break
        for position, job in enumerate(jobs):
            if _clock() >= deadline:
                _release_all(admin, jobs[position:])
                return handled
            if not _run_job(admin, job, contents_for, deadline):
                _release_all(admin, jobs[position + 1 :])
                return handled
            handled += 1
    return handled


def purge_expired() -> int:
    """Delete file text past each workspace's retention limit. Labels and scanner output stay."""
    admin = get_admin_client()
    total = 0
    for _ in range(MAX_PURGE_BATCHES):
        purged = repository.purge_expired(admin, PURGE_BATCH)
        total += purged
        if purged < PURGE_BATCH:
            break
    logger.info("Training text purge finished files_purged=%s", total)
    return total
