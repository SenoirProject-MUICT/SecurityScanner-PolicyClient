"""Live status of a pull request, and merging, closing, and reopening it.

Reading uses the person's own authorization when they have one, so what they may do reflects their
account. Changing a pull request always uses it: Policy Desk never acts as the App on someone's behalf.
"""

import logging
import threading
import time
from dataclasses import dataclass

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import (
    require_reviewer_or_above,
    require_security_admin_or_owner,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubError,
    GitHubRateLimited,
    GitHubRefused,
    GitHubUnauthorized,
    get_github_app,
)
from policydesk_api.integrations.github_pull_requests import Overview, get_overview
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.schemas.repository import MergeInput
from policydesk_api.services import github_accounts, repository_sync
from policydesk_api.services.audit_operations import github_operation
from policydesk_api.services.github_accounts import LinkedAccount
from policydesk_api.services.scanner_setup_files import REVIEW_CHECK_NAME

logger = logging.getLogger("policydesk.api.pull_requests")

WRITE_PERMISSIONS = {"ADMIN", "MAINTAIN", "WRITE"}
AUDIT_ACTIONS = {
    "merge": "pull_request.merged",
    "close": "pull_request.closed",
    "reopen": "pull_request.reopened",
}
ACT_ON_PULL_REQUESTS = "Only a security admin or the owner can change pull requests."
REQUIRED_PERMISSIONS = {
    "checks": "read",
    "statuses": "read",
    "pull_requests": "write",
    "contents": "write",
}
PERMISSION_LABELS = {
    "checks": "Checks",
    "statuses": "Commit statuses",
    "pull_requests": "Pull requests",
    "contents": "Contents",
}
LEVELS = {"read": 1, "write": 2, "admin": 3}
# Pages poll while checks run, so the App's own permissions are not asked for on every request.
PERMISSION_TTL_SECONDS = 20
_permission_cache: dict[int, tuple[float, dict]] = {}
_permission_lock = threading.Lock()


@dataclass(frozen=True)
class Target:
    row: dict
    repository_row: dict
    connection: dict


def get_status(user: AuthenticatedUser, workspace_id: str, request_id: str) -> dict:
    target = get_target(user, workspace_id, request_id)
    permissions = _permissions(target.connection)
    account = github_accounts.linked_account(user.id)
    overview, account, can_see = _read(user.id, target, account)
    stale = _store_if_changed(target, overview)
    return _map_status(overview, account, can_see, permissions, stale)


def merge(user: AuthenticatedUser, workspace_id: str, request_id: str, payload: MergeInput) -> dict:
    def write(target: Target, account: LinkedAccount) -> None:
        get_github_app().merge_pull_request(
            account.token,
            target.repository_row["full_name"],
            target.row["number"],
            payload.method,
            payload.head_sha,
            payload.title,
            payload.message,
        )

    return _act(user, workspace_id, request_id, "merge", write, method=payload.method)


def close(user: AuthenticatedUser, workspace_id: str, request_id: str) -> dict:
    return _set_state(user, workspace_id, request_id, "closed", "close")


def reopen(user: AuthenticatedUser, workspace_id: str, request_id: str) -> dict:
    return _set_state(user, workspace_id, request_id, "open", "reopen")


def _set_state(
    user: AuthenticatedUser, workspace_id: str, request_id: str, state: str, action: str
) -> dict:
    def write(target: Target, account: LinkedAccount) -> None:
        get_github_app().set_pull_request_state(
            account.token, target.repository_row["full_name"], target.row["number"], state
        )

    def already(target: Target) -> bool:
        live = get_github_app().get_pull_request(
            target.connection["installation_id"],
            target.repository_row["full_name"],
            target.row["number"],
        )
        return (live.state == "open") == (state == "open")

    return _act(user, workspace_id, request_id, action, write, already=already)


def _act(
    user: AuthenticatedUser,
    workspace_id: str,
    request_id: str,
    action: str,
    write,
    *,
    already=None,
    **extra: str,
) -> dict:
    """Do the action on GitHub and record it. When ``already`` is true there is nothing to do."""
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, ACT_ON_PULL_REQUESTS)
    target = get_target(user, workspace_id, request_id)
    account = github_accounts.linked_account(user.id)
    if not account:
        raise HTTPException(
            status_code=403,
            detail="Authorize GitHub first, so this is done under your own account.",
        )
    details = {
        "repository": target.repository_row["full_name"],
        "number": target.row["number"],
        **extra,
    }
    try:
        unchanged = already is not None and already(target)
    except GitHubRateLimited as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    except GitHubError as error:
        # Read with the installation's token, so this says nothing about the person's authorization.
        raise HTTPException(status_code=502, detail=str(error)) from error
    try:
        if not unchanged:
            with github_operation(
                get_admin_client(),
                workspace_id,
                AUDIT_ACTIONS[action],
                target_type="pull_request",
                target_id=request_id,
                target_label=f"{target.repository_row['name']} #{target.row['number']}",
                details=details,
            ):
                write(target, account)
    except GitHubUnauthorized as error:
        github_accounts.unlink(user.id)
        raise HTTPException(status_code=403, detail=str(error)) from error
    except GitHubRefused as refused:
        raise _refusal(action, account.login, refused) from refused
    except GitHubRateLimited as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    if not unchanged:
        logger.info("Pull request %s by user_id=%s request_id=%s", action, user.id, request_id)
    try:
        repository_sync.refresh_pull_request(
            target.connection, target.repository_row, target.row["number"]
        )
        return get_status(user, workspace_id, request_id)
    except GitHubError as error:
        # The change happened; only reading it back failed. Never report that as a failed action.
        raise HTTPException(
            status_code=502,
            detail=f"Done on GitHub, but the new state could not be read: {error} Refresh the page.",
        ) from error


def _refusal(action: str, login: str, refused: GitHubRefused) -> HTTPException:
    message = str(refused)
    if "not accessible by integration" in message.lower():
        return HTTPException(
            status_code=403,
            detail=f"GitHub refused: your GitHub App is not allowed to do this here. GitHub said: {message}",
        )
    if refused.status in (403, 404):
        return HTTPException(
            status_code=403,
            detail=f"GitHub did not let @{login} {action} this pull request. GitHub said: {message}",
        )
    return HTTPException(
        status_code=409, detail=f"GitHub could not {action} this pull request: {message}"
    )


def get_target(user: AuthenticatedUser, workspace_id: str, request_id: str) -> Target:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    row = repository.get_review_request_row(user.supabase, request_id, workspace_id)
    repository_row = row and repository.get_repository_row(
        user.supabase, row["repository_id"], workspace_id
    )
    connection = repository_row and repository.get_connection_row(
        user.supabase, repository_row["connection_id"], workspace_id
    )
    if not connection or not repository_row["is_linked"]:
        raise HTTPException(
            status_code=404,
            detail="This pull request could not be found. Refresh the page and try again.",
        )
    if connection["status"] != "active":
        raise HTTPException(
            status_code=409,
            detail="This GitHub installation is suspended. Unsuspend it on GitHub first.",
        )
    if connection.get("paused_at") is not None:
        raise HTTPException(
            status_code=409,
            detail="This GitHub connection is paused after restoring the workspace. Sync it from workspace settings first.",
        )
    return Target(row, repository_row, connection)


def _read(
    user_id: str, target: Target, account: LinkedAccount | None
) -> tuple[Overview, LinkedAccount | None, bool]:
    app = get_github_app()
    owner, name, number = (
        target.repository_row["owner"],
        target.repository_row["name"],
        target.row["number"],
    )
    try:
        if account:
            try:
                return get_overview(app, account.token, owner, name, number), account, True
            except GitHubUnauthorized:
                github_accounts.unlink(user_id)
                account = None
            except GitHubRateLimited:
                raise
            except GitHubError:
                # Not found for this account, or refused by an organization rule such as single sign-on.
                # Members still see imported pull requests, but this account cannot act on this one.
                token = app.installation_token(target.connection["installation_id"])
                return get_overview(app, token, owner, name, number), account, False
        token = app.installation_token(target.connection["installation_id"])
        return get_overview(app, token, owner, name, number), account, False
    except GitHubRateLimited as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


def _store_if_changed(target: Target, overview: Overview) -> bool:
    """Bring the imported copy up to date when GitHub has moved on. Returns whether the page should reload it."""
    row = target.row
    if (overview.state, overview.head_sha, overview.title) != (
        row["state"],
        row["head_sha"],
        row["title"],
    ):
        try:
            repository_sync.refresh_pull_request(
                target.connection, target.repository_row, row["number"]
            )
            return True
        except GitHubError as error:
            logger.warning(
                "Could not refresh pull request request_id=%s error_type=%s",
                row["id"],
                type(error).__name__,
            )
    elif overview.checks_state != row.get("checks_state"):
        repository.update_request_checks_state(
            get_admin_client(), row["id"], row["workspace_id"], overview.checks_state
        )
    return False


def _permissions(connection: dict) -> dict:
    """What the installation still lacks, and who can grant it."""
    installation_id = connection["installation_id"]
    with _permission_lock:
        cached = _permission_cache.get(installation_id)
        if cached and cached[0] > time.time():
            return cached[1]
    app = get_github_app()
    try:
        installation = app.get_installation(installation_id)
        info = app.get_app_info()
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    missing = [
        name
        for name, level in REQUIRED_PERMISSIONS.items()
        if LEVELS.get(installation.permissions.get(name, ""), 0) < LEVELS[level]
    ]
    # If the App itself does not ask for it, approving on the installation cannot help.
    operator = any(
        LEVELS.get(info.permissions.get(name, ""), 0) < LEVELS[REQUIRED_PERMISSIONS[name]]
        for name in missing
    )
    result = {
        "missing": missing,
        "grant": [
            f"{PERMISSION_LABELS[name]}: {'Read and write' if REQUIRED_PERMISSIONS[name] == 'write' else 'Read-only'}"
            for name in missing
        ],
        "fixedBy": None if not missing else "operator" if operator else "owner",
        "url": None
        if not missing
        else info.settings_url
        if operator
        else app.installation_settings_url(
            connection["account_login"], connection["account_type"], installation_id
        ),
        "account": connection["account_login"],
    }
    with _permission_lock:
        _permission_cache[installation_id] = (time.time() + PERMISSION_TTL_SECONDS, result)
    return result


def _blocked(reason: str) -> dict:
    return {"allowed": False, "reason": reason}


ALLOWED = {"allowed": True, "reason": None}


def action_availability(
    overview: Overview, account: LinkedAccount | None, can_see: bool, missing: list[str]
) -> dict:
    """Why each action is or is not offered. GitHub still has the final say when it is attempted."""
    if not account:
        reason = "Authorize GitHub to do this under your own account."
        return {name: _blocked(reason) for name in ("merge", "close", "reopen")}
    if not can_see:
        reason = f"Your GitHub account @{account.login} does not have access to this repository."
        return {name: _blocked(reason) for name in ("merge", "close", "reopen")}
    if "pull_requests" in missing:
        change = _blocked("Your GitHub App does not have permission to change pull requests yet.")
    elif not overview.viewer_can_update:
        change = _blocked(
            f"@{account.login} needs write access to this repository, or to be the author."
        )
    else:
        change = ALLOWED
    return {
        "merge": _merge_availability(overview, account, missing),
        "close": change,
        "reopen": change,
    }


def _merge_availability(overview: Overview, account: LinkedAccount, missing: list[str]) -> dict:
    failing = [
        check.name
        for check in overview.checks
        if check.required and check.status in ("failure", "cancelled")
    ]
    running = [
        check.name
        for check in overview.checks
        if check.required and check.status in ("queued", "in_progress")
    ]
    if "contents" in missing or "pull_requests" in missing:
        return _blocked("Your GitHub App does not have permission to merge yet.")
    if overview.viewer_permission not in WRITE_PERMISSIONS:
        return _blocked(f"@{account.login} does not have write access to this repository.")
    if overview.is_draft:
        return _blocked("This is a draft. Mark it ready for review on GitHub first.")
    if overview.mergeable == "CONFLICTING" or overview.merge_state == "DIRTY":
        return _blocked(
            f"This branch has conflicts with {overview.target_branch}. Resolve them, then merge."
        )
    if overview.mergeable == "UNKNOWN":
        return _blocked("GitHub is still checking whether this can be merged.")
    if failing:
        return _blocked(f"Required checks are failing: {', '.join(dict.fromkeys(failing))}.")
    if running:
        return _blocked(f"Waiting for required checks: {', '.join(dict.fromkeys(running))}.")
    if overview.merge_state == "BEHIND":
        return _blocked(
            f"This branch must be updated with {overview.target_branch} before merging."
        )
    if overview.merge_state == "BLOCKED":
        if overview.review_decision == "CHANGES_REQUESTED":
            return _blocked(
                "A reviewer requested changes, and branch protection requires them to be resolved."
            )
        if overview.review_decision == "REVIEW_REQUIRED":
            return _blocked("Branch protection requires an approving review before merging.")
        return _blocked(
            "Branch protection is blocking this merge, for example a required check that has not reported."
        )
    if not overview.methods:
        return _blocked("This repository does not allow any merge method.")
    return ALLOWED


def _listed_checks(checks: list) -> list:
    """The App's review check repeats the workflow's decision job: list it only when it is required."""
    own = (REVIEW_CHECK_NAME, f"{REVIEW_CHECK_NAME} (")
    return [
        check
        for check in checks
        if check.required or not (check.name == own[0] or check.name.startswith(own[1]))
    ]


def _map_status(
    overview: Overview, account: LinkedAccount | None, can_see: bool, permissions: dict, stale: bool
) -> dict:
    return {
        "state": overview.state,
        "isDraft": overview.is_draft,
        "headSha": overview.head_sha,
        "sourceBranch": overview.source_branch,
        "targetBranch": overview.target_branch,
        "mergeable": overview.mergeable.lower(),
        "mergeState": overview.merge_state.lower(),
        "reviewDecision": overview.review_decision.lower() if overview.review_decision else None,
        "checksState": overview.checks_state,
        "checksTruncated": overview.checks_truncated,
        "checks": [
            {
                "name": check.name,
                "source": check.source,
                "status": check.status,
                "required": check.required,
                "startedAt": check.started_at,
                "completedAt": check.completed_at,
                "url": check.url,
                "description": check.description,
                "checkRunId": check.check_run_id,
                "workflowRunId": check.workflow_run_id,
                "jobId": check.job_id,
                "conclusion": check.conclusion,
                "output": {
                    "title": check.output_title,
                    "summary": check.output_summary,
                    "text": check.output_text,
                },
            }
            for check in _listed_checks(overview.checks)
        ],
        "mergeMethods": overview.methods,
        "mergeMessages": overview.messages,
        "githubLogin": account.login if account else None,
        "actions": action_availability(overview, account, can_see, permissions["missing"]),
        "permissions": permissions,
        "stale": stale,
    }
