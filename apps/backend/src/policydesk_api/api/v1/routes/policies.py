from typing import Annotated

from fastapi import APIRouter, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.policy import (
    ApprovalDecisionInput,
    PolicyInput,
    PolicyPublishInput,
    PolicyResponse,
    PolicyStatusInput,
    PolicyUpdateInput,
    ReviewDecisionInput,
)
from policydesk_api.services import policies as service

router = APIRouter(prefix="/policies", tags=["policies"])


@router.get("", response_model=list[PolicyResponse])
def list_policies(
    user: CurrentUser,
    workspace_id: Annotated[str, Query(min_length=1)],
) -> list[dict]:
    return service.list_policies(user, workspace_id)


@router.get(
    "/enabled",
    response_model=list[PolicyResponse],
    summary="List enabled policies",
    description=(
        "Return every enabled (`status == 'active'`) policy in the caller's workspace, "
        "ordered by most recently updated first. Excludes `draft`, `pending`, `rejected`, "
        "and `inactive` policies. Requires an active workspace membership (Owner, Security "
        "admin, or Reviewer). Consumers enforcing date windows should also check "
        "`effectiveFrom` and `effectiveUntil` in their own time zone."
    ),
    responses={
        401: {"description": "Missing, invalid, or expired Bearer token."},
        403: {"description": "Caller is not an active member of the requested workspace."},
    },
)
def list_enabled_policies(
    user: CurrentUser,
    workspace_id: Annotated[
        str, Query(min_length=1, description="Workspace ID to list enabled policies for.")
    ],
) -> list[dict]:
    return service.list_enabled_policies(user, workspace_id)


@router.post("", status_code=201, response_model=PolicyResponse)
def create_policy(
    payload: PolicyInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return service.create_policy(user, workspace_id, payload)


@router.put("/{policy_id}", response_model=PolicyResponse)
def update_policy(
    policy_id: str,
    payload: PolicyUpdateInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.update_policy(user, workspace_id, policy_id, payload)


@router.patch("/{policy_id}/status", response_model=PolicyResponse)
def set_policy_status(
    policy_id: str,
    payload: PolicyStatusInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.set_policy_status(
        user, workspace_id, policy_id, payload.status, payload.local_date
    )


@router.post("/{policy_id}/publish", response_model=PolicyResponse)
def publish_policy(
    policy_id: str,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
    payload: PolicyPublishInput | None = None,
) -> dict:
    local_date = payload.local_date if payload else None
    return service.publish_policy(user, workspace_id, policy_id, local_date)


@router.post("/{policy_id}/submit", response_model=PolicyResponse)
def submit_policy(
    policy_id: str,
    payload: ApprovalDecisionInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.submit_policy(
        user, workspace_id, policy_id, payload.note, payload.expected_version
    )


@router.post("/{policy_id}/approve", response_model=PolicyResponse)
def approve_policy(
    policy_id: str,
    payload: ReviewDecisionInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.approve_policy(
        user, workspace_id, policy_id, payload.note, payload.expected_version, payload.local_date
    )


@router.post("/{policy_id}/reject", response_model=PolicyResponse)
def reject_policy(
    policy_id: str,
    payload: ReviewDecisionInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.reject_policy(
        user, workspace_id, policy_id, payload.note, payload.expected_version
    )


@router.get("/{policy_id}/history")
def list_policy_history(
    policy_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> list[dict]:
    return service.list_policy_history(user, workspace_id, policy_id)


@router.delete("/{policy_id}", status_code=204)
def delete_policy(
    policy_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> None:
    service.delete_policy(user, workspace_id, policy_id)


@router.get("/activity")
def list_policy_activity(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> list[dict]:
    return service.list_policy_activity(user, workspace_id)
