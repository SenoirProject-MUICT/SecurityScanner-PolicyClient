"""Scan a pull request again: ask GitHub to run the latest scan's workflow run once more.

Every run costs GitHub Actions minutes and intent analysis calls, so one press at a time and one a
minute starts a run for a pull request, and a workspace has twenty an hour. Repository, run and
commit come from Zentra's records and from GitHub, never from the caller. The new attempt is imported
and judged like any other scan; earlier results stay.

The counts live in this process, like the other limits (see ``core.rate_limit``).
"""

import logging
import math
import threading
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from time import monotonic

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.errors import CodedError
from policydesk_api.core.permissions import require_security_admin_or_owner
from policydesk_api.core.rate_limit import get_scan_again_in_flight, get_scan_again_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.validation import is_valid_uuid
from policydesk_api.integrations.github import (
    GitHubError,
    GitHubNotFound,
    GitHubRateLimited,
    GitHubRefused,
    GitHubResultUnknown,
    get_github_app,
)
from policydesk_api.integrations.github_reviews import GitHubReviews, review_client
from policydesk_api.repositories import repository_integrations as integrations
from policydesk_api.repositories import scan_history as history
from policydesk_api.schemas.scan import advisory_text
from policydesk_api.services.audit_operations import github_operation
from policydesk_api.services.scan_import import (
    authority_for,
    base_changed_since,
    gate_workflow,
)
from policydesk_api.services.scan_review_delivery import (
    permission_missing,
    rerun_refusal,
    still_connected,
)
from policydesk_api.services.scanner_setup_files import gate_app_id

logger = logging.getLogger("policydesk.api.scan_rerun")

FORBIDDEN = "Only a security admin or the owner can scan again."
PER_HOUR = 20
PRESS_SECONDS = 60
# How long a second press waits to learn what the first one came to.
FIRST_PRESS_WAIT_SECONDS = 30
# A press may wait on another one, and a waiting press holds a server thread.
PRESSES_AT_ONCE = 2  # per person
# GitHub's limits: 30 days from the first run, and 50 re-runs after it.
MAX_RUN_AGE = timedelta(days=30)
MAX_ATTEMPT = 51
# A scan still marked scanning after this long is treated as stalled: its webhook may never arrive.
STALLED_AFTER = timedelta(minutes=30)

_REFUSED = {
    "no_scan": "There is no scan to run again.",
    "already_running": "This scan is already running.",
    "pr_closed": "The pull request is closed.",
    "repository_disconnected": "Reconnect GitHub for this repository, then try again.",
    "head_changed": "A newer commit was pushed. It gets its own scan.",
    "run_missing": "Can\u2019t scan again. GitHub no longer has this run. Push a commit.",
    "run_too_old": "Can\u2019t scan again. Older than 30 days. Push a commit.",
    "run_limit": "Can\u2019t scan again. GitHub\u2019s limit of 50 runs is reached. Push a commit.",
    "base_changed": "Can\u2019t scan again. The target branch changed. Push a commit.",
    "workflow_off": "The scanner workflow is off on GitHub. Turn it on, then try again.",
}
TRY_AGAIN = "Another scan request is still going. Try again in a moment."
NO_ANSWER = "GitHub didn\u2019t answer. The scan may have started, so check again in a minute."


def _refuse(code: str, detail: str | None = None) -> CodedError:
    return CodedError(409, code, detail or _REFUSED[code])


def _stalled(scan: dict) -> bool:
    """Whether a scan still marked scanning started more than 30 minutes ago."""
    value = scan.get("started_at") or scan.get("created_at")
    if not isinstance(value, str):
        return False
    try:
        started = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    if started.tzinfo is None:
        started = started.replace(tzinfo=UTC)
    return datetime.now(UTC) - started > STALLED_AFTER


@dataclass
class _Press:
    name: str
    at: float | None = None  # None while GitHub is being asked
    unknown: bool = False


_presses: dict[tuple[str, str], _Press] = {}
_changed = threading.Condition()
_hour = threading.Lock()


def reset() -> None:
    """Forget every press. For tests."""
    with _changed:
        _presses.clear()


def _take_turn(key: tuple[str, str], name: str) -> None:
    """Claim the pull request, or say what the press before this one came to."""
    with _changed:
        first = _presses.get(key)
        if first and first.at is None:
            settled = _changed.wait_for(
                lambda: (held := _presses.get(key)) is None or held.at is not None,
                FIRST_PRESS_WAIT_SECONDS,
            )
            if not settled:
                raise _refuse("try_again", TRY_AGAIN)
        now = monotonic()
        for stale in [
            other
            for other, press in _presses.items()
            if press.at is not None and now - press.at >= PRESS_SECONDS
        ]:
            del _presses[stale]
        if held := _presses.get(key):
            if held.unknown:
                raise CodedError(504, "no_answer", NO_ANSWER)
            raise _refuse("already_started", f"{held.name} already started this scan.")
        _presses[key] = _Press(name)


def _end_turn(key: tuple[str, str], asked: str | None) -> None:
    """``asked`` is "started" or "unknown" after GitHub may have started a run, else None."""
    with _changed:
        if asked:
            _presses[key].at = monotonic()
            _presses[key].unknown = asked == "unknown"
        else:
            _presses.pop(key, None)
        _changed.notify_all()


@contextmanager
def _one_of_few(user_id: str) -> Generator[None]:
    going = get_scan_again_in_flight().acquire(user_id, PRESSES_AT_ONCE, TRY_AGAIN)
    try:
        going.__enter__()
    except HTTPException as full:
        raise CodedError(429, "try_again", TRY_AGAIN, retry_after=1) from full
    try:
        yield
    finally:
        going.__exit__(None, None, None)


def _count_one(workspace_id: str) -> float | None:
    with _hour:
        # Inside the lock: two first calls at once could otherwise each build a limiter.
        limiter = get_scan_again_limiter()
        wait = limiter.retry_after(workspace_id, PER_HOUR)
        if wait is None:
            return limiter.record(workspace_id)
    minutes = math.ceil(wait / 60)
    raise CodedError(
        429,
        "too_many_scans",
        f"{PER_HOUR} scans in the last hour. Try again in {minutes} "
        f"minute{'' if minutes == 1 else 's'}.",
        retry_after=wait,
    )


def scan_again(
    user: AuthenticatedUser, workspace_id: str, request_id: str, expected_head_sha: str
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, FORBIDDEN)
    request = (
        integrations.get_review_request_row(user.supabase, request_id, workspace_id)
        if is_valid_uuid(request_id)
        else None
    )
    if not request:
        raise HTTPException(status_code=404, detail="Pull request not found.")
    # Postgres accepts other spellings of an id. Every limit and record uses the stored ones.
    name = user.name.strip() or "Someone"
    workspace_id, request_id = request["workspace_id"], request["id"]
    key = (workspace_id, request_id)
    with _one_of_few(user.id):
        _take_turn(key, name)
        asked = None
        try:
            counted = _count_one(workspace_id)
            try:
                started = _start(user, request, expected_head_sha)
                asked = "started"
            except CodedError as error:
                asked = "unknown" if error.code == "no_answer" else None
                raise
            finally:
                if not asked:
                    get_scan_again_limiter().release(workspace_id, counted)
        finally:
            _end_turn(key, asked)
    logger.info("Scan asked for again by user_id=%s request_id=%s", user.id, request_id)
    return {"startedBy": name, **started}


def _start(user: AuthenticatedUser, request: dict, expected_head_sha: str) -> dict:
    admin, workspace_id = get_admin_client(), request["workspace_id"]
    repo = integrations.get_repository_row(admin, request["repository_id"], workspace_id)
    connection = (
        integrations.get_connection_row(admin, repo["connection_id"], workspace_id)
        if repo and repo["is_linked"]
        else None
    )
    if not connection or connection["status"] != "active":
        raise _refuse("repository_disconnected")
    number = request["number"]
    scan = history.latest_scan(admin, repo["id"], number)
    if request["state"] != "open":
        raise _refuse("pr_closed")
    if not scan:
        raise _refuse("no_scan")
    if scan["head_sha"] != expected_head_sha:
        raise _refuse("head_changed")
    if scan["status"] == "pending" and not _stalled(scan):
        raise _refuse("already_running")
    # A fork stays a fork and a changed target stays changed. The workflow reasons of an earlier
    # import may be out of date, so ``_check`` compares the workflows as they are now.
    reason = scan["advisory_reason"]
    if reason == "fork":
        raise _refuse(reason, advisory_text(reason, scan["workflow_path"]))
    if reason == "base_changed":
        raise _refuse("base_changed")

    app = get_github_app()
    try:
        installation = app.get_installation(connection["installation_id"])
        if installation.permissions.get("actions") != "write":
            raise _no_permission(app, installation)
        reads = app.scanner_installation_token(installation.id, repo["provider_repository_id"])
        reader = review_client(app, reads, repo["owner"], repo["name"])
        _check(reader, repo, number, scan)
        # The reads above take a while: a disconnect during them must not be followed by a write.
        if not still_connected(admin, repo):
            raise _refuse("repository_disconnected")
        token = app.rerun_installation_token(installation.id, repo["provider_repository_id"])
    except GitHubRateLimited as error:
        raise CodedError(429, "github_busy", str(error), retry_after=error.retry_after) from error
    except GitHubError as error:
        # Nothing was asked for yet, so nothing started.
        raise CodedError(
            502, "github_unavailable", "GitHub didn\u2019t answer. Try again in a minute."
        ) from error

    # The person may have been removed or demoted while GitHub was being read.
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, FORBIDDEN)
    run_id, attempt = scan["provider_run_id"], scan["run_attempt"]
    attempt = max(attempt, scan["live_attempt"]) + 1
    try:
        with github_operation(
            admin,
            workspace_id,
            "scanner.rerun_requested",
            target_type="pull_request",
            target_id=request["id"],
            target_label=f"{repo['name']} #{number}",
            details={
                "repository": repo["full_name"],
                "number": number,
                "head_sha": scan["head_sha"],
                "run_id": run_id,
                "attempt": attempt,
            },
        ):
            review_client(app, token, repo["owner"], repo["name"]).rerun_run(run_id)
    except GitHubResultUnknown as error:
        raise CodedError(504, "no_answer", NO_ANSWER) from error
    except GitHubRateLimited as error:
        raise CodedError(429, "github_busy", str(error), retry_after=error.retry_after) from error
    except GitHubRefused as refused:
        raise _refusal(app, installation, str(refused)) from refused
    return {
        "headSha": scan["head_sha"],
        "runId": run_id,
        "attempt": attempt,
        "url": f"{repo['html_url'].rstrip('/')}/actions/runs/{run_id}",
    }


def _check(reader: GitHubReviews, repo: dict, number: int, scan: dict) -> None:
    """What GitHub says now. Notes the run's latest attempt on ``scan``."""
    provider_id, head, path = (
        repo["provider_repository_id"],
        scan["head_sha"],
        scan["workflow_path"],
    )
    pull = reader.pull_request(number)
    if pull.get("state") != "open":
        raise _refuse("pr_closed")
    if (pull.get("head") or {}).get("sha") != head:
        raise _refuse("head_changed")
    try:
        run = reader.run(scan["provider_run_id"])
    except GitHubNotFound as error:
        raise _refuse("run_missing") from error
    if (
        (run.get("repository") or {}).get("id") != provider_id
        or run.get("head_sha") != head
        or str(run.get("path", "")).split("@")[0] != path
    ):
        raise _refuse("run_missing")
    if run.get("status") != "completed":
        raise _refuse("already_running")
    created = datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
    if datetime.now(UTC) - created > MAX_RUN_AGE:
        raise _refuse("run_too_old")
    if run["run_attempt"] >= MAX_ATTEMPT:
        raise _refuse("run_limit")
    scan["live_attempt"] = run["run_attempt"]
    if base_changed_since(reader, {**pull, "number": number}, run):
        raise _refuse("base_changed")
    if reader.workflow_state(run["workflow_id"]) != "active":
        raise _refuse("workflow_off")
    # The same comparison as at import, so a run that could not count is not paid for.
    default_branch = reader.default_branch(provider_id)
    base = (pull.get("base") or {}).get("ref")

    def blob(found: dict | None) -> str | None:
        return found.get("sha") if isinstance(found, dict) else None

    at_head = reader.workflow(path, head)
    target = None
    if base and base != default_branch:
        target = blob(reader.workflow(path, f"refs/heads/{base}"))
    reason = authority_for(
        True,
        ((pull.get("head") or {}).get("repo") or {}).get("id"),
        provider_id,
        blob(at_head),
        blob(reader.workflow(path, f"refs/heads/{default_branch}")),
        target,
    )
    gate = None if reason else gate_workflow(at_head)
    if gate and (gate_app_id(gate) is None or run.get("event") != "pull_request"):
        reason = "workflow_changed"
    if reason:
        raise _refuse(reason, advisory_text(reason, path))


def _no_permission(app, installation) -> CodedError:
    outcome = permission_missing(app, installation, "actions", "Actions")
    detail = outcome.reason
    if "on this account" in detail:
        detail = (
            "Zentra can\u2019t start scans yet. A GitHub owner of "
            f"{installation.account_login} must accept the Actions permission."
        )
    return CodedError(409, "permission_missing", detail, url=outcome.url)


def _refusal(app, installation, message: str) -> HTTPException:
    """GitHub said no, so nothing started."""
    code = {
        "already_running": "already_running",
        "too_old": "run_too_old",
        "limit": "run_limit",
        "disabled": "workflow_off",
    }.get(refusal := rerun_refusal(message))
    if code:
        return _refuse(code)
    if refusal == "no_access":
        try:
            return _no_permission(app, installation)
        except GitHubError:
            pass
    return _refuse("github_refused", f"GitHub did not start the scan: {message[:300]}")
