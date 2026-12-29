import logging
from collections.abc import Callable
from typing import Any, Literal

from policydesk_api.core.audit_actor import record_delivery_id
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import GitHubError, get_github_app
from policydesk_api.integrations.github_pull_requests import get_checks_state
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.repositories import workspaces as workspaces_repo
from policydesk_api.services import (
    repository_sync,
    scan_checks,
    scan_import,
    scanner_setup,
    scanner_status,
)

logger = logging.getLogger("policydesk.api.github_webhooks")

Outcome = Literal["processed", "ignored"]
DeliveryStatus = Literal["accepted", "duplicate", "ignored"]


def _handle_pull_request(admin: Any, payload: dict) -> Outcome:
    connection = _connection_for(admin, payload)
    repository_row = repository.get_repository_by_provider_id(
        admin, (payload.get("repository") or {}).get("id") or 0
    )
    number = (payload.get("pull_request") or {}).get("number") or payload.get("number")
    if (
        not connection
        or connection["status"] != "active"
        or not repository_row
        or repository_row["connection_id"] != connection["id"]
        or not repository_row["is_linked"]
        or not number
    ):
        return "ignored"
    if scanner_setup.is_open_setup_pull(admin, repository_row, int(number)):
        # Policy Desk's own scanner setup pull request: note when it is merged or closed.
        scanner_setup.sync_pull_request(
            admin,
            repository_row,
            scanner_setup.client_for(connection, repository_row),
            int(number),
        )
    # Event payloads can be stale or partial, so the pull request is always re-read from the API.
    repository_sync.refresh_pull_request(connection, repository_row, int(number))
    if payload.get("action") == "edited" and (payload.get("changes") or {}).get("base"):
        scan_checks.retargeted(repository_row["id"], int(number))
    return "processed"


def _handle_checks(admin: Any, payload: dict) -> Outcome:
    """A check or commit status changed: update the summary on the open pull requests at that commit."""
    connection = _connection_for(admin, payload)
    repository_row = repository.get_repository_by_provider_id(
        admin, (payload.get("repository") or {}).get("id") or 0
    )
    # check_run and check_suite nest the commit; status events carry it at the top.
    sha = (payload.get("check_run") or payload.get("check_suite") or {}).get(
        "head_sha"
    ) or payload.get("sha")
    if (
        not connection
        or connection["status"] != "active"
        or not repository_row
        or repository_row["connection_id"] != connection["id"]
        or not repository_row["is_linked"]
        or not sha
    ):
        return "ignored"
    rows = repository.list_open_request_rows_at(
        admin, repository_row["id"], repository_row["workspace_id"], sha
    )
    if not rows:
        return "ignored"
    app = get_github_app()
    token = app.installation_token(connection["installation_id"])
    for row in rows:
        state = get_checks_state(
            app, token, repository_row["owner"], repository_row["name"], row["number"]
        )
        repository.update_request_checks_state(
            admin, row["id"], repository_row["workspace_id"], state
        )
    return "processed"


def _scan_target(admin: Any, payload: dict) -> tuple[dict, dict] | None:
    connection = _connection_for(admin, payload)
    if not connection or connection["status"] != "active":
        return None
    repo = repository.get_repository_by_provider_id(
        admin, (payload.get("repository") or {}).get("id") or 0
    )
    if not repo or not repo["is_linked"] or repo["connection_id"] != connection["id"]:
        return None
    return connection, repo


def _handle_workflow_run(admin: Any, payload: dict) -> Outcome:
    target = _scan_target(admin, payload)
    run = payload.get("workflow_run") or {}
    if not target or run.get("status") != "completed":
        return "ignored"
    connection, repo = target
    client = scan_import.github_scans(connection, repo)
    settings = scan_import.scanner_settings(admin, repo)
    configured = settings.get("workflow_path_override") or settings.get("detected_workflow_path")
    path = str(run.get("path") or "").partition("@")[0]
    if configured is None or path == configured:
        settings = scanner_status.refresh_detection(admin, connection, repo, webhook=True)
    imported = scan_import.import_run(admin, client, repo, settings, run, source="webhook")
    # A decision carried over to this scan (same content, same policy) has to reach GitHub again.
    if imported:
        scan_checks.deliver_pending(repo["id"])
    return "processed" if imported else "ignored"


def _handle_push(admin: Any, payload: dict) -> Outcome:
    target = _scan_target(admin, payload)
    branch = (payload.get("repository") or {}).get("default_branch")
    if (
        not target
        or not branch
        or payload.get("deleted")
        or payload.get("ref") != f"refs/heads/{branch}"
    ):
        return "ignored"
    connection, repo = target
    scanner_status.refresh_detection(admin, connection, repo, webhook=True)
    return "processed"


def _handle_check_run(admin: Any, payload: dict) -> Outcome:
    summary = _handle_checks(admin, payload)
    imported = False
    if payload.get("action") in {"created", "in_progress"}:
        check = payload.get("check_run") or {}
        if (check.get("app") or {}).get("slug") == "github-actions":
            target = _scan_target(admin, payload)
            if target:
                connection, repo = target
                client = scan_import.github_scans(connection, repo)
                imported = scan_import.import_active_check(admin, client, repo, check)
    return "processed" if imported else summary


def _handle_installation(admin: Any, payload: dict) -> Outcome:
    connection = _connection_for(admin, payload, allow_paused=True)
    if not connection:
        return "ignored"
    if payload["action"] == "deleted":
        repository.delete_connection_row(admin, connection["id"], connection["workspace_id"])
        get_github_app().forget_tokens(installation_id=connection["installation_id"])
    else:
        repository.update_connection_status(
            admin,
            connection["id"],
            connection["workspace_id"],
            "suspended" if payload["action"] == "suspend" else "active",
        )
    if payload["action"] in {"deleted", "suspend"}:
        repository_sync.notify_connection_lost(connection)
    return "processed"


def _handle_installation_repositories(admin: Any, payload: dict) -> Outcome:
    connection = _connection_for(admin, payload)
    if not connection or connection["status"] != "active":
        return "ignored"
    repository_sync.sync_connection(connection)
    return "processed"


HANDLERS: dict[str, tuple[frozenset[str | None], Callable[[Any, dict], Outcome]]] = {
    "check_run": (
        frozenset({"created", "in_progress", "completed", "rerequested"}),
        _handle_check_run,
    ),
    "workflow_run": (frozenset({"completed"}), _handle_workflow_run),
    "push": (frozenset({None}), _handle_push),
    "check_suite": (frozenset({"requested", "rerequested", "completed"}), _handle_checks),
    # Commit status events have no action.
    "status": (frozenset({None}), _handle_checks),
    "pull_request": (
        frozenset(
            {
                "opened",
                "reopened",
                "synchronize",
                "closed",
                "ready_for_review",
                "converted_to_draft",
                "edited",
            }
        ),
        _handle_pull_request,
    ),
    "installation": (frozenset({"deleted", "suspend", "unsuspend"}), _handle_installation),
    "installation_repositories": (
        frozenset({"added", "removed"}),
        _handle_installation_repositories,
    ),
}


def record_delivery(
    delivery_id: str, event: str, payload: dict
) -> tuple[DeliveryStatus, dict | None]:
    """Store the delivery for replay protection. Returns the row to process in the background, if any."""
    admin = get_admin_client()
    action = payload.get("action")
    # The App is public, so strangers can install it and GitHub sends their events too. An installation no
    # workspace linked costs this one lookup: nothing is stored or processed.
    if (payload.get("installation") or {}).get("id") and not _connection_for(
        admin, payload, allow_paused=(event == "installation")
    ):
        return "ignored", None
    delivery = repository.create_delivery_row(admin, delivery_id, event, action)
    if delivery is None:
        delivery = repository.claim_failed_delivery_row(admin, delivery_id, event, action)
    if delivery is None:
        return "duplicate", None
    actions, _ = HANDLERS.get(event, (frozenset(), None))
    if action not in actions:
        repository.finish_delivery_row(admin, delivery["id"], "ignored")
        return "ignored", None
    return "accepted", delivery


def process_delivery(delivery: dict, payload: dict) -> None:
    admin = get_admin_client()
    record_delivery_id(delivery["delivery_id"])
    _, handler = HANDLERS[delivery["event"]]
    try:
        outcome = handler(admin, payload)
    except GitHubError as error:
        repository.finish_delivery_row(admin, delivery["id"], "failed", str(error))
    except Exception:
        logger.exception(
            "GitHub webhook processing crashed delivery_id=%s event=%s",
            delivery["delivery_id"],
            delivery["event"],
        )
        repository.finish_delivery_row(
            admin, delivery["id"], "failed", "Processing stopped because of an unexpected error."
        )
    else:
        repository.finish_delivery_row(admin, delivery["id"], outcome)


def _connection_for(admin: Any, payload: dict, *, allow_paused: bool = False) -> dict | None:
    installation_id = (payload.get("installation") or {}).get("id")
    if not installation_id:
        return None
    connection = repository.get_connection_by_installation(admin, int(installation_id))
    if (
        not connection
        or (not allow_paused and connection.get("paused_at") is not None)
        or not workspaces_repo.is_active(admin, connection["workspace_id"])
    ):
        return None
    return connection
