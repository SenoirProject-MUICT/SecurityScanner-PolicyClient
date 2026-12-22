from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import require_owner, require_security_admin_or_owner
from policydesk_api.repositories import scan_reviews as repository
from policydesk_api.schemas.scan_reviews import ReviewStatus, RiskTypeInput

_REVIEW_PERMISSION = "Only security admins and owners can access security reviews."
_OWNER_PERMISSION = "Only the workspace owner can manage risk types."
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
    return repository.list_reviews(
        user.supabase,
        workspace_id,
        status=status,
        repository_id=repository_id,
        pr_number=pr_number,
        offset=offset,
        limit=limit,
    )


def count_reviews(user: AuthenticatedUser, workspace_id: str) -> dict:
    _require_reviewer(user, workspace_id)
    return {"completed": repository.count_completed_reviews(user.supabase, workspace_id)}


def get_review(user: AuthenticatedUser, workspace_id: str, review_id: str) -> dict:
    _require_reviewer(user, workspace_id)
    review = repository.get_review(user.supabase, workspace_id, review_id)
    if review is None:
        raise HTTPException(status_code=404, detail="Scan review not found.")
    return review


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
    return _rpc(
        user,
        "save_scan_review_decision",
        workspace_id,
        p_review_id=review_id,
        **{f"p_{field}": value for field, value in decision.items()},
    )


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
