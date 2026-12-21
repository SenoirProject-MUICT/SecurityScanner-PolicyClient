import logging
from datetime import UTC, datetime, timedelta
from typing import cast

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import GitHubNotFound
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.services import repository_sync, scan_import

logger = logging.getLogger(__name__)


def reconcile_repository(connection: dict, repo: dict, head_sha: str | None = None) -> None:
    admin = get_admin_client()
    client = scan_import.github_scans(connection, repo)
    settings = scan_import.scanner_settings(admin, repo)
    since = (datetime.now(UTC) - timedelta(days=7)).date()
    for run in client.runs(head_sha=head_sha, created=f">={since.isoformat()}"):
        run_id, latest_attempt = run.get("id"), run.get("run_attempt")
        if type(run_id) is not int or type(latest_attempt) is not int:
            continue
        known = (
            admin.table("scan_runs")
            .select("run_attempt,audit_verdict:record->>verdict")
            .eq("repository_id", repo["id"])
            .eq("workspace_id", repo["workspace_id"])
            .eq("provider_run_id", run_id)
            .eq("status", "completed")
            .execute()
            .data
        )
        recorded = {
            row["run_attempt"]
            for row in cast(list[dict], known)
            if row.get("audit_verdict") is not None
        }
        for attempt in range(latest_attempt, 0, -1):
            if attempt in recorded or (
                attempt == latest_attempt and run.get("status") != "completed"
            ):
                continue
            try:
                candidate = run if attempt == latest_attempt else client.run(run_id, attempt)
            except GitHubNotFound:
                continue
            recognized = scan_import.import_run(
                admin,
                client,
                repo,
                settings,
                candidate,
                source="reconciliation",
            )
            if not recognized:
                break


def reconcile_pr(workspace_id: str, repo_id: str, number: int, mirrored_head: str) -> None:
    admin = get_admin_client()
    try:
        repo = repository.get_repository_row(admin, repo_id, workspace_id)
        if not repo or not repo["is_linked"]:
            return
        connection = repository.get_connection_row(admin, repo["connection_id"], workspace_id)
        if connection and connection["status"] == "active":
            client = scan_import.github_scans(connection, repo)
            pull = client.pull_request(number)
            head_sha = scan_import.valid_head_sha((pull.get("head") or {}).get("sha"))
            if head_sha:
                if head_sha != mirrored_head:
                    repository_sync.refresh_pull_request(connection, repo, number)
                reconcile_repository(connection, repo, head_sha)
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
                reconcile_repository(connection, repo)
            except Exception as error:
                failures += 1
                logger.warning(
                    "Nightly scan reconciliation failed repository_id=%s error_type=%s",
                    repo["id"],
                    type(error).__name__,
                )
    return failures
