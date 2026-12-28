import logging
from collections import Counter
from datetime import UTC, datetime
from typing import Any, Literal

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations import github
from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    GitHubUnauthorized,
    get_github_app,
)
from policydesk_api.integrations.github_pull_requests import get_checks_state
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.repositories import scan_reviews
from policydesk_api.services import notifications, scan_checks

logger = logging.getLogger("policydesk.api.repository_sync")

SyncStatus = Literal["idle", "syncing", "succeeded", "failed"]


def _clean_text(value: str | None) -> str | None:
    return value.replace("\x00", "") if isinstance(value, str) else value


def repository_values(connection: dict, repo: github.Repository) -> dict:
    return {
        "workspace_id": connection["workspace_id"],
        "connection_id": connection["id"],
        "provider_repository_id": repo.id,
        "owner": _clean_text(repo.owner) or "",
        "name": _clean_text(repo.name) or "",
        "full_name": _clean_text(repo.full_name) or "",
        "html_url": _clean_text(repo.html_url) or "",
        "default_branch": _clean_text(repo.default_branch) or "",
        "is_private": repo.is_private,
        "description": _clean_text(repo.description) or None,
        "language": _clean_text(repo.language) or None,
        "stargazers_count": max(0, int(repo.stargazers_count)),
        "forks_count": max(0, int(repo.forks_count)),
        "visibility": repo.visibility,
        "provider_updated_at": _clean_text(repo.updated_at) or None,
    }


def request_values(
    repository_row: dict,
    pr: github.PullRequest,
    files: list[github.ChangedFile],
    checks_state: str | None = None,
) -> dict:
    counts = Counter(file.status for file in files)
    return {
        "workspace_id": repository_row["workspace_id"],
        "repository_id": repository_row["id"],
        "provider_request_id": pr.id,
        "number": pr.number,
        "title": _clean_text(pr.title) or "",
        "description": _clean_text(pr.body) or "",
        "html_url": _clean_text(pr.html_url) or "",
        "state": pr.state,
        "is_draft": pr.is_draft,
        "author_login": _clean_text(pr.author_login) or "",
        "author_avatar_url": _clean_text(pr.author_avatar_url),
        "source_branch": _clean_text(pr.source_branch) or "",
        "target_branch": _clean_text(pr.target_branch) or "",
        "head_sha": _clean_text(pr.head_sha) or "",
        "base_sha": _clean_text(pr.base_sha) or "",
        "checks_state": checks_state,
        "files_added": counts["added"],
        "files_modified": counts["modified"],
        "files_removed": counts["removed"],
        "files_renamed": counts["renamed"],
        "additions": sum(file.additions for file in files),
        "deletions": sum(file.deletions for file in files),
        "provider_created_at": pr.created_at,
        "provider_updated_at": pr.updated_at,
        "closed_at": pr.closed_at,
        "merged_at": pr.merged_at,
    }


def file_values(file: github.ChangedFile) -> dict:
    return {
        "filename": _clean_text(file.filename) or "",
        "previous_filename": _clean_text(file.previous_filename),
        "status": file.status,
        "additions": file.additions,
        "deletions": file.deletions,
        "changes": file.changes,
        "patch": _clean_text(file.patch),
        "blob_sha": _clean_text(file.blob_sha),
    }


def sync_connection(connection: dict) -> None:
    """Mirror the repositories the installation can see, then sync the linked ones' pull requests."""
    admin, app = get_admin_client(), get_github_app()
    try:
        rows = _mirror_repositories(admin, app, connection)
    except GitHubError as error:
        repository.update_connection_sync(
            admin, connection["id"], connection["workspace_id"], str(error)
        )
        if isinstance(error, (GitHubUnauthorized, GitHubAccessDenied, GitHubNotFound)):
            notify_connection_lost(connection)
        raise
    linked = [row for row in rows if row["is_linked"]]
    # Mark them all before importing any, so the page never sees a gap where nothing looks busy.
    repository.update_repository_rows(
        admin,
        [row["id"] for row in linked],
        connection["workspace_id"],
        {"sync_status": "syncing", "sync_error": None},
        connection_id=connection["id"],
    )
    repository.update_connection_sync(admin, connection["id"], connection["workspace_id"], None)
    for repository_row in linked:
        # A disconnect can land during a long import: stop before fetching anything for it.
        if _still_connected(admin, connection, repository_row):
            _sync_repository(admin, app, connection, repository_row)


def notify_connection_lost(connection: dict) -> None:
    day = datetime.now(UTC).date().isoformat()
    workspace_id = connection["workspace_id"]
    dedupe_key = f"gh-conn-lost:{connection['id']}:{day}"
    event_id = notifications.record_event(
        "workspace.github_connection_lost",
        workspace_id=workspace_id,
        subject_type="connection",
        subject_id=str(connection["id"]),
        link=f"/{workspace_id}/workspace-management?section=integrations",
        dedupe_key=dedupe_key,
    )
    notifications.notify_workspace(
        workspace_id,
        "workspace.github_connection_lost",
        dedupe_key=dedupe_key,
        event_id=event_id,
    )


def sync_new_connection(connection: dict) -> None:
    """The first import, run after the browser has already been redirected back."""
    try:
        sync_connection(connection)
    except GitHubError as error:
        logger.warning(
            "First import failed connection_id=%s error_type=%s",
            connection["id"],
            type(error).__name__,
        )
    except Exception as error:
        logger.error(
            "First import crashed connection_id=%s error_type=%s",
            connection["id"],
            getattr(error, "code", None) or type(error).__name__,
        )
        repository.update_connection_sync(
            get_admin_client(),
            connection["id"],
            connection["workspace_id"],
            "Sync stopped because of an unexpected error. Try again.",
        )


def sync_repositories(connection: dict, repository_ids: list[str]) -> None:
    """Import pull requests for repositories that were just linked, without re-reading the installation."""
    admin, app = get_admin_client(), get_github_app()
    for repository_row in repository.list_repository_rows(
        admin, connection["workspace_id"], connection["id"]
    ):
        if (
            repository_row["is_linked"]
            and repository_row["id"] in repository_ids
            and _still_connected(admin, connection, repository_row)
        ):
            _sync_repository(admin, app, connection, repository_row)


def refresh_pull_request(connection: dict, repository_row: dict, number: int) -> None:
    admin, app = get_admin_client(), get_github_app()
    _store_pull_request(
        admin,
        app,
        connection,
        repository_row,
        app.get_pull_request(connection["installation_id"], repository_row["full_name"], number),
    )


def refresh_scanner_pull_request(
    connection: dict, repository_row: dict, app: GitHubApp, pull: dict
) -> None:
    # The PR mirror stays on the normal installation token: the scanner token is down-scoped
    # (no statuses:read), so reusing it would turn the stored checks_state into null.
    _store_pull_request(
        get_admin_client(),
        app,
        connection,
        repository_row,
        github.parse_pull_request(pull),
    )


def reconcile_all() -> dict[str, int]:
    """Re-sync every active connection to repair missed webhooks. Safe to run on any schedule."""
    connections = repository.list_active_connection_rows(get_admin_client())
    failed = 0
    for connection in connections:
        try:
            sync_connection(connection)
        except GitHubError as error:
            failed += 1
            logger.warning(
                "Reconciliation failed connection_id=%s installation_id=%s error_type=%s",
                connection["id"],
                connection["installation_id"],
                type(error).__name__,
            )
        except Exception as error:
            failed += 1
            logger.error(
                "Reconciliation crashed connection_id=%s error_type=%s",
                connection["id"],
                getattr(error, "code", None) or type(error).__name__,
            )
    return {"connections": len(connections), "failed": failed}


def _mirror_repositories(admin: Any, app: GitHubApp, connection: dict) -> list[dict]:
    visible = app.list_installation_repositories(connection["installation_id"])
    visible_ids = [repo.id for repo in visible]
    workspace_id = connection["workspace_id"]
    # Includes disconnected rows: one that returns keeps its id, history and link choice.
    existing = repository.list_repository_rows(admin, workspace_id)
    # The repositories picked while installing are followed; ones that appear later wait in the picker.
    link_new = not any(
        row["connection_id"] == connection["id"] or row["provider_repository_id"] in visible_ids
        for row in existing
    )

    def save(listed: list, detach_elsewhere: list[int]) -> dict:
        saved = repository.mirror_connection_repositories(
            admin,
            connection["id"],
            workspace_id,
            [dict(repository_values(connection, repo), is_linked=link_new) for repo in listed],
            detach_elsewhere,
        )
        if saved["disconnected"]:
            app.forget_tokens(repository_ids=set(saved["disconnected"]))
        return saved

    saved = save(visible, [])
    if not saved["held"]:
        return saved["repositories"]
    # Another workspace has these. The listing may be older than their move there, so GitHub is
    # asked again, after the save above committed: no database lock waits on this request.
    try:
        visible = app.list_installation_repositories(connection["installation_id"])
    except GitHubError as error:
        logger.warning(
            "Left repositories with their workspace connection_id=%s error_type=%s",
            connection["id"],
            type(error).__name__,
        )
        return saved["repositories"]  # the next sync decides
    still_here = [repo.id for repo in visible if repo.id in saved["held"]]
    if not still_here:
        return saved["repositories"]
    return save(visible, still_here)["repositories"]


def _still_connected(admin: Any, connection: dict, repository_row: dict) -> bool:
    row = repository.get_repository_row(admin, repository_row["id"], connection["workspace_id"])
    return bool(row) and row["connection_id"] == connection["id"]


def _sync_repository(admin: Any, app: GitHubApp, connection: dict, repository_row: dict) -> None:
    _set_sync_status(admin, repository_row, "syncing")
    try:
        heads = _sync_pull_requests(admin, app, connection, repository_row)
        _import_missed_scans(admin, connection, repository_row, heads)
    except GitHubError as error:
        failure = str(error)
    except Exception:
        logger.exception("Repository sync crashed repository_id=%s", repository_row["id"])
        failure = "Sync stopped because of an unexpected error. Try again."
    else:
        _set_sync_status(admin, repository_row, "succeeded")
        return
    if not _still_connected(admin, connection, repository_row):
        return
    _set_sync_status(admin, repository_row, "failed", failure)
    day = datetime.now(UTC).date().isoformat()
    workspace_id = connection["workspace_id"]
    dedupe_key = f"gh-sync-failed:{repository_row['id']}:{day}"
    event_data = {
        "repository_id": str(repository_row["id"]),
        "repository": repository_row["full_name"],
    }
    event_id = notifications.record_event(
        "workspace.github_sync_failed",
        workspace_id=workspace_id,
        subject_type="repository",
        subject_id=str(repository_row["id"]),
        link=f"/{workspace_id}/repositories/{repository_row['id']}",
        data=event_data,
        dedupe_key=dedupe_key,
    )
    notifications.notify_workspace(
        workspace_id,
        "workspace.github_sync_failed",
        data={"repository": repository_row["full_name"]},
        dedupe_key=dedupe_key,
        event_id=event_id,
    )


def _import_missed_scans(
    admin: Any, connection: dict, repository_row: dict, heads: list[str]
) -> None:
    """The first sync after a gap: read what was scanned meanwhile before anything is sent."""
    # A disconnect clears last_synced_at, so a failed first sync is tried again.
    if not repository_row.get("last_gap_ended_at") or repository_row.get("last_synced_at"):
        return
    if not scan_reviews.has_scans(admin, repository_row["workspace_id"], repository_row["id"]):
        return  # nothing older that could be sent
    # Imported here: scan_reconciliation imports this module.
    from policydesk_api.services import scan_reconciliation

    server_errors = []
    for head in dict.fromkeys(heads):
        scan_reconciliation.import_runs(
            connection, repository_row, head, server_errors=server_errors
        )
    if server_errors:
        raise server_errors[0]  # the sync fails, so the next one tries again
    scan_checks.deliver_pending(repository_row["id"])


def _sync_pull_requests(
    admin: Any, app: GitHubApp, connection: dict, repository_row: dict
) -> list[str]:
    """Returns the head commits of the open pull requests."""
    installation_id, full_name = connection["installation_id"], repository_row["full_name"]
    known_open = {
        row["provider_request_id"]: row["number"]
        for row in repository.list_open_request_rows(
            admin, repository_row["id"], repository_row["workspace_id"]
        )
    }
    open_requests = app.list_open_pull_requests(installation_id, full_name)
    for pr in open_requests:
        _store_pull_request(admin, app, connection, repository_row, pr)
    # Rows still open locally but missing from GitHub's open list were closed or merged while no webhook arrived.
    for provider_request_id in known_open.keys() - {pr.id for pr in open_requests}:
        try:
            pr = app.get_pull_request(installation_id, full_name, known_open[provider_request_id])
        except GitHubNotFound:
            continue
        _store_pull_request(admin, app, connection, repository_row, pr)
    return [pr.head_sha for pr in open_requests]


def _store_pull_request(
    admin: Any,
    app: GitHubApp,
    connection: dict,
    repository_row: dict,
    pr: github.PullRequest,
) -> None:
    # Always refetch files: skipping "unchanged" requests would never repair a run that stopped between these writes.
    files = app.list_pull_request_files(
        connection["installation_id"],
        repository_row["full_name"],
        pr.number,
    )
    checks_state = get_checks_state(
        app,
        app.installation_token(connection["installation_id"]),
        repository_row["owner"],
        repository_row["name"],
        pr.number,
    )
    row = repository.upsert_request_row(
        admin, request_values(repository_row, pr, files, checks_state)
    )
    repository.replace_request_file_rows(
        admin, row["id"], repository_row["workspace_id"], [file_values(file) for file in files]
    )
    notifications.notify_current_blocked_scan(repository_row["id"], pr.number)


def _set_sync_status(
    admin: Any, repository_row: dict, status: SyncStatus, error: str | None = None
) -> None:
    values: dict = {"sync_status": status, "sync_error": error}
    if status == "succeeded":
        values["last_synced_at"] = datetime.now(UTC).isoformat()
    repository.update_repository_row(
        admin,
        repository_row["id"],
        repository_row["workspace_id"],
        values,
        connection_id=repository_row["connection_id"],
    )
