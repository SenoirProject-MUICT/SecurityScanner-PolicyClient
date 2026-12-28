import logging
from datetime import UTC, datetime, timedelta
from typing import cast

import httpx

from policydesk_api.core.audit_actor import actor_scope
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubNotFound,
    GitHubRateLimited,
    GitHubServerError,
    GitHubUnauthorized,
    GitHubUnavailable,
)
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.services import notifications, repository_sync, scan_checks, scan_import

logger = logging.getLogger(__name__)
MAX_RECENT_ATTEMPTS = 5
# Failures the next run would meet too: GitHub refusing us or unreachable, or the database unreachable.
# A server error is not one of them: GitHub can keep failing on a single run.
STOPS_THE_PASS = (
    GitHubRateLimited,
    GitHubUnauthorized,
    GitHubAccessDenied,
    GitHubUnavailable,
    httpx.TransportError,
)


def reconcile_repository(
    connection: dict, repo: dict, head_sha: str | None = None, *, client=None
) -> int:
    """Import the missed runs, then send what is waiting. Returns how many imports failed."""
    failed = import_runs(connection, repo, head_sha, client=client)
    # Also the retry for a decision whose sender stopped part way.
    scan_checks.deliver_pending(repo["id"])
    return failed


def import_runs(
    connection: dict,
    repo: dict,
    head_sha: str | None = None,
    *,
    client=None,
    server_errors: list[GitHubServerError] | None = None,
) -> int:
    """Import the recent runs that are not stored yet. Returns how many failed; the next pass retries.

    A caller with no next pass passes server_errors, to fail after the other runs are imported.
    """
    admin = get_admin_client()
    client = client or scan_import.github_scans(connection, repo)
    settings = scan_import.scanner_settings(admin, repo)
    since = (datetime.now(UTC) - timedelta(days=7)).date()
    # Commits and workflows with a failed run: an older result of one must not stand in for it.
    failed: set[tuple] = set()
    # Defer blocked-PR checks until all earlier attempts in this batch are stored.
    blocked_attempts: list[tuple[int, int]] = []
    try:
        for run in client.runs(head_sha=head_sha, created=f">={since.isoformat()}"):
            run_id, latest_attempt = run.get("id"), run.get("run_attempt")
            if type(run_id) is not int or type(latest_attempt) is not int:
                continue
            subject = (run.get("head_sha"), run.get("path"))
            if subject in failed:
                continue
            known = (
                admin.table("scan_runs")
                .select("run_attempt,record_retry_until")
                .eq("repository_id", repo["id"])
                .eq("workspace_id", repo["workspace_id"])
                .eq("provider_run_id", run_id)
                .eq("status", "completed")
                .execute()
                .data
            )
            now = datetime.now(UTC)
            terminal = {
                row["run_attempt"]
                for row in cast(list[dict], known)
                if row["record_retry_until"] is None
                or datetime.fromisoformat(row["record_retry_until"]) <= now
            }
            for attempt in range(latest_attempt, max(0, latest_attempt - MAX_RECENT_ATTEMPTS), -1):
                if attempt in terminal or (
                    attempt == latest_attempt and run.get("status") != "completed"
                ):
                    continue
                try:
                    try:
                        candidate = (
                            run if attempt == latest_attempt else client.run(run_id, attempt)
                        )
                    except GitHubNotFound:
                        continue
                    recognized = scan_import.import_run(
                        admin,
                        client,
                        repo,
                        settings,
                        candidate,
                        source="reconciliation",
                        notify_blocked=blocked_attempts,
                    )
                except Exception as error:
                    if isinstance(error, GitHubServerError):
                        if server_errors is not None:
                            server_errors.append(error)
                    elif isinstance(error, STOPS_THE_PASS):
                        raise
                    failed.add(subject)
                    logger.warning(
                        "Scan run import failed repository_id=%s run_id=%s attempt=%s error_type=%s",
                        repo["id"],
                        run_id,
                        attempt,
                        type(error).__name__,
                    )
                    break
                if recognized is False:
                    break
    finally:
        for run_id, attempt in reversed(blocked_attempts):
            notifications.notify_scan_blocked(repo["id"], run_id, attempt)
    return len(failed)


def _claim_head(admin, workspace_id: str, repo_id: str, head_sha: str) -> bool:
    claim = admin.rpc(
        "claim_pr_scan_reconciliation",
        {
            "p_workspace_id": workspace_id,
            "p_repository_id": repo_id,
            "p_head_sha": head_sha,
        },
    ).execute()
    return bool(claim.data)


# Opening a review request starts this, and it can create or reassign reviews: not the reader's doing.
@actor_scope(kind="system")
def reconcile_pr(workspace_id: str, repo_id: str, number: int, mirrored_head: str) -> None:
    if not scan_import.valid_head_sha(mirrored_head):
        return
    admin = get_admin_client()
    try:
        repo = repository.get_repository_row(admin, repo_id, workspace_id)
        if (
            not repo
            or not repo["is_linked"]
            or not _claim_head(admin, workspace_id, repo_id, mirrored_head)
        ):
            return
        connection = repository.get_connection_row(admin, repo["connection_id"], workspace_id)
        if not connection or connection["status"] != "active":
            return
        client = scan_import.github_scans(connection, repo)
        # A lightweight lookup still detects a missed force-push when the mirror has a trusted scan.
        pull = client.pull_request(number)
        head_sha = scan_import.valid_head_sha((pull.get("head") or {}).get("sha"))
        if not head_sha:
            return
        if head_sha != mirrored_head:
            # This PR's mirror must follow its head even when another PR already claimed that commit.
            repository_sync.refresh_scanner_pull_request(connection, repo, client.app, pull)
            if not _claim_head(admin, workspace_id, repo_id, head_sha):
                return
        # Always look: a rerun on this head may have finished without a webhook. Known final attempts are skipped.
        reconcile_repository(connection, repo, head_sha, client=client)
    except Exception as error:
        logger.warning(
            "PR scan reconciliation failed repository_id=%s error_type=%s",
            repo_id,
            type(error).__name__,
        )


def reconcile_all() -> int:
    admin = get_admin_client()
    failures = 0
    for connection in repository.list_active_connection_rows(admin):
        for repo in repository.list_repository_rows(
            admin, connection["workspace_id"], connection["id"]
        ):
            if not repo["is_linked"]:
                continue
            try:
                failures += bool(reconcile_repository(connection, repo))
            except Exception as error:
                failures += 1
                logger.warning(
                    "Nightly scan reconciliation failed repository_id=%s error_type=%s",
                    repo["id"],
                    type(error).__name__,
                )
    return failures
