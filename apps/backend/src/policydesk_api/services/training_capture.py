"""Fetches and verifies the files of training samples, and purges expired file text.

File text is sensitive: it is held only in local variables and sent straight to the database.
Nothing here logs file paths, text, or exception messages.
"""

import hashlib
import logging
import math
import time
from collections.abc import Callable

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubApp,
    GitHubError,
    GitHubRateLimited,
    get_github_app,
)
from policydesk_api.integrations.github_contents import MAX_FILE_BYTES, FileTooLarge, GitHubContents
from policydesk_api.repositories import repository_integrations
from policydesk_api.repositories import training as repository
from policydesk_api.services.pull_request_checks import _installation_reads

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
    token = app.installation_token(connection["installation_id"])
    return GitHubContents(app, token, repo["full_name"])


class _Unavailable(Exception):
    def __init__(self, reason: str) -> None:
        self.reason = reason


class _Retry(Exception):
    def __init__(self, seconds: int, reason: str) -> None:
        self.seconds, self.reason = seconds, reason


def _backoff(attempts: int) -> int:
    return min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** max(0, attempts - 1))


def _cooldown_remaining(app: GitHubApp, installation_id: int) -> int:
    # The cooldown is shared with the pull request checks reads of the same installation.
    reads = _installation_reads(app, installation_id)
    with reads.lock:
        return math.ceil(reads.retry_at - time.monotonic())


def _start_cooldown(app: GitHubApp, installation_id: int, seconds: int) -> None:
    reads = _installation_reads(app, installation_id)
    with reads.lock:
        reads.retry_at = max(reads.retry_at, time.monotonic() + seconds)


def _capture_files(admin, job: dict, target: dict, contents_for: ContentsFor | None) -> None:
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
    if connection["status"] != "active":
        raise _Retry(_backoff(job["attempts"]), "connection_inactive")

    app = get_github_app()
    installation_id = connection["installation_id"]
    remaining = _cooldown_remaining(app, installation_id)
    if remaining > 0:
        raise _Retry(remaining, "rate_limited")
    try:
        client = (contents_for or github_contents)(connection, repo)
        for file in repository.list_pending_files(admin, job["sample_id"]):
            status, text, detail = _read_file(client, file, target["head_sha"])
            repository.store_file(
                admin, job["sample_id"], job["lease_token"], file["path"], status, text, detail
            )
    except GitHubRateLimited as error:
        _start_cooldown(app, installation_id, error.retry_after)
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


def _run_job(admin, job: dict, contents_for: ContentsFor | None) -> None:
    sample_id, token = job["sample_id"], job["lease_token"]
    target = repository.get_sample_target(admin, sample_id)
    try:
        if not target:
            raise _Unavailable("sample_removed")
        _capture_files(admin, job, target, contents_for)
    except _Unavailable as unavailable:
        repository.abandon_job(admin, sample_id, token, unavailable.reason)
        return
    except _Retry as retry:
        _retry_or_abandon(admin, job, retry.seconds, retry.reason)
        return
    except Exception as error:
        # The message is not logged: it could contain file text.
        logger.warning(
            "Training capture failed sample_id=%s error_type=%s", sample_id, type(error).__name__
        )
        _retry_or_abandon(admin, job, _backoff(job["attempts"]), "unexpected_error")
        return
    repository.finish_job(admin, sample_id, token, None, None)


def _retry_or_abandon(admin, job: dict, seconds: int, reason: str) -> None:
    if job["attempts"] >= MAX_ATTEMPTS:
        logger.warning(
            "Training capture gave up sample_id=%s attempts=%s reason=%s",
            job["sample_id"],
            job["attempts"],
            reason,
        )
        repository.abandon_job(admin, job["sample_id"], job["lease_token"], "retries_exhausted")
        return
    repository.finish_job(admin, job["sample_id"], job["lease_token"], seconds, reason)


def process_jobs(
    limit: int = JOBS_PER_CLAIM,
    *,
    workspace_id: str | None = None,
    contents_for: ContentsFor | None = None,
    run_seconds: float = RUN_SECONDS,
) -> int:
    """Fetch the files of due samples. Jobs are claimed with a lease, so runs can overlap safely."""
    admin = get_admin_client()
    deadline = time.monotonic() + run_seconds
    handled = 0
    while time.monotonic() < deadline:
        jobs = repository.claim_jobs(admin, limit, LEASE_SECONDS, workspace_id)
        if not jobs:
            break
        for job in jobs:
            _run_job(admin, job, contents_for)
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
