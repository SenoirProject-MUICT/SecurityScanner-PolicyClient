import logging

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import require_owner, require_security_admin_or_owner
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import get_github_app
from policydesk_api.integrations.github_reviews import review_client
from policydesk_api.repositories import repository_integrations as integrations
from policydesk_api.repositories import scan_reviews as repository
from policydesk_api.schemas.scan_reviews import ReviewStatus, RiskTypeInput
from policydesk_api.services import scan_import

logger = logging.getLogger("policydesk.api.scan_reviews")

_REVIEW_PERMISSION = "Only security admins and owners can access security reviews."
_OWNER_PERMISSION = "Only the workspace owner can manage risk types."
_SETTINGS_PERMISSION = "Only the workspace owner can change this setting."
_RPC_ERROR_STATUS = {"PT403": 403, "PT404": 404, "PT409": 409, "PT422": 422}


def _require_reviewer(user: AuthenticatedUser, workspace_id: str) -> None:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _REVIEW_PERMISSION)


def _rpc(user: AuthenticatedUser, name: str, workspace_id: str, **params) -> dict:
    try:
        return repository.review_rpc(
            user.supabase, name, {"p_workspace_id": workspace_id, **params}
        )
    except APIError as error:
        status = _RPC_ERROR_STATUS.get(error.code or "")
        if status is None:
            raise
        raise HTTPException(status_code=status, detail=error.message) from error


def list_reviews(
    user: AuthenticatedUser,
    workspace_id: str,
    *,
    status: ReviewStatus | None,
    repository_id: str | None,
    pr_number: int | None,
    offset: int,
    limit: int,
) -> list[dict]:
    _require_reviewer(user, workspace_id)
    rows = repository.list_reviews(
        user.supabase,
        workspace_id,
        status=status,
        repository_id=repository_id,
        pr_number=pr_number,
        offset=offset,
        limit=limit,
    )
    return [_with_disconnection(row) for row in rows]


def _with_disconnection(row: dict) -> dict:
    """Since when the review's repository is disconnected, read with it from the repository's row."""
    repo = row.get("repositories") or {}
    return {**row, "repository_disconnected_at": repo.get("disconnected_at")}


def count_reviews(user: AuthenticatedUser, workspace_id: str) -> dict:
    _require_reviewer(user, workspace_id)
    return {"completed": repository.count_completed_reviews(user.supabase, workspace_id)}


def get_review(user: AuthenticatedUser, workspace_id: str, review_id: str) -> dict:
    _require_reviewer(user, workspace_id)
    review = repository.get_review(user.supabase, workspace_id, review_id)
    if review is None:
        raise HTTPException(status_code=404, detail="Scan review not found.")
    return _with_disconnection(review)


def list_events(
    user: AuthenticatedUser, workspace_id: str, review_id: str, offset: int, limit: int
) -> list[dict]:
    get_review(user, workspace_id, review_id)
    return repository.list_events(user.supabase, workspace_id, review_id, offset, limit)


def assign(
    user: AuthenticatedUser, workspace_id: str, review_id: str, assignee_id: str | None
) -> dict:
    _require_reviewer(user, workspace_id)
    return _rpc(
        user,
        "assign_scan_review",
        workspace_id,
        p_review_id=review_id,
        p_assignee_id=assignee_id,
    )


def save_decision(
    user: AuthenticatedUser, workspace_id: str, review_id: str, decision: dict
) -> dict:
    _require_reviewer(user, workspace_id)
    if decision.get("decision") == "safe":
        _ensure_author(user, workspace_id, review_id)
    return _rpc(
        user,
        "save_scan_review_decision",
        workspace_id,
        p_review_id=review_id,
        **{f"p_{field}": value for field, value in decision.items()},
    )


def approval(user: AuthenticatedUser, workspace_id: str, review_id: str) -> dict:
    """Whether the caller may mark a review safe, why not, and who else can."""
    _require_reviewer(user, workspace_id)
    _ensure_author(user, workspace_id, review_id)
    return _rpc(user, "scan_review_approval", workspace_id, p_review_id=review_id)


def get_settings(user: AuthenticatedUser, workspace_id: str) -> dict:
    _require_reviewer(user, workspace_id)
    return {
        "allow_self_approval": repository.allows_self_approval(get_admin_client(), workspace_id)
    }


def save_settings(user: AuthenticatedUser, workspace_id: str, allow_self_approval: bool) -> dict:
    require_owner(user.supabase, workspace_id, user.id, _SETTINGS_PERMISSION)
    return _rpc(
        user,
        "set_scan_review_settings",
        workspace_id,
        p_allow_self_approval=allow_self_approval,
    )


def _ensure_author(user: AuthenticatedUser, workspace_id: str, review_id: str) -> None:
    """Fill in the author of a review opened before authors were recorded."""
    review = repository.get_review(user.supabase, workspace_id, review_id)
    if not review or review.get("pr_number") is None:
        return
    try:
        admin = get_admin_client()
        repository_id, number = review["repository_id"], review["pr_number"]
        if repository.get_pull_author(admin, repository_id, number):
            return
        repo = integrations.get_repository_row(admin, repository_id, workspace_id)
        connection = integrations.get_connection_row(admin, repo["connection_id"], workspace_id)
        if not integrations.is_connection_usable(connection):  # disconnected or paused
            return
        app = get_github_app()
        token = app.scanner_installation_token(
            connection["installation_id"], repo["provider_repository_id"]
        )
        reader = review_client(app, token, repo["owner"], repo["name"])
        scan_import.record_author(admin, reader, repository_id, number)
    except Exception:
        # The database then refuses "safe" because the author is unknown.
        logger.exception("A pull request author could not be read review_id=%s", review_id)


def send_again(user: AuthenticatedUser, workspace_id: str, review_id: str) -> dict:
    _require_reviewer(user, workspace_id)
    return _rpc(user, "request_scan_review_delivery", workspace_id, p_review_id=review_id)


def list_risk_types(user: AuthenticatedUser, workspace_id: str, version: int | None) -> dict:
    _require_reviewer(user, workspace_id)
    return _rpc(user, "read_scan_risk_types", workspace_id, p_version=version)


def change_risk_type(
    user: AuthenticatedUser, workspace_id: str, key: str, new_type: RiskTypeInput | None
) -> dict:
    require_owner(user.supabase, workspace_id, user.id, _OWNER_PERMISSION)
    return _rpc(
        user,
        "change_scan_risk_type",
        workspace_id,
        p_key=key,
        p_name=new_type.name if new_type else None,
        p_definition=new_type.definition if new_type else None,
    )
