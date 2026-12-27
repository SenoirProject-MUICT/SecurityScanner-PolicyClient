from typing import Annotated

from fastapi import APIRouter, Path, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.policy import (
    ApprovalDecisionInput,
    PolicyBulkInput,
    PolicyBulkResult,
    PolicyCreateInput,
    PolicyPublishInput,
    PolicyStatusInput,
    PolicyUpdateInput,
    PolicyVersionResponse,
    ReviewDecisionInput,
)
from policydesk_api.services import policies as service

router = APIRouter(prefix="/policies", tags=["policies"])


@router.get("")
def list_policies(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> list[dict]:
    return service.list_policies(user, workspace_id)


@router.post("", status_code=201)
def create_policy(
    payload: PolicyCreateInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return service.create_policy(user, workspace_id, payload)


@router.post("/bulk", response_model=list[PolicyBulkResult])
def bulk_change(
    payload: PolicyBulkInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> list[dict]:
    """Change up to 200 distinct policies. Results follow input order. Only changed items are audited."""
    return service.bulk_change(user, workspace_id, payload)


@router.put("/{policy_id}")
def update_policy(
    policy_id: str,
    payload: PolicyUpdateInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.update_policy(user, workspace_id, policy_id, payload)


@router.patch("/{policy_id}/status")
def set_policy_status(
    policy_id: str,
    payload: PolicyStatusInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.set_policy_status(
        user, workspace_id, policy_id, payload.status, payload.local_date
    )


@router.post("/{policy_id}/publish")
def publish_policy(
    policy_id: str,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
    payload: PolicyPublishInput | None = None,
) -> dict:
    local_date = payload.local_date if payload else None
    return service.publish_policy(user, workspace_id, policy_id, local_date)


@router.post("/{policy_id}/submit")
def submit_policy(
    policy_id: str,
    payload: ApprovalDecisionInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.submit_policy(
        user, workspace_id, policy_id, payload.note, payload.expected_version
    )


@router.post("/{policy_id}/approve")
def approve_policy(
    policy_id: str,
    payload: ReviewDecisionInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.approve_policy(
        user, workspace_id, policy_id, payload.note, payload.expected_version, payload.local_date
    )


@router.post("/{policy_id}/reject")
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


@router.get("/{policy_id}/versions", response_model=list[PolicyVersionResponse])
def list_policy_versions(
    policy_id: str,
    user: CurrentUser,
    workspace_id: Annotated[str, Query(min_length=1)],
) -> list[dict]:
    return service.list_policy_versions(user, workspace_id, policy_id)


@router.get("/{policy_id}/versions/{version}", response_model=PolicyVersionResponse)
def get_policy_version(
    policy_id: str,
    version: Annotated[int, Path(ge=1, le=2_147_483_647)],
    user: CurrentUser,
    workspace_id: Annotated[str, Query(min_length=1)],
) -> dict:
    return service.get_policy_version(user, workspace_id, policy_id, version)


@router.delete("/{policy_id}", status_code=204)
def delete_policy(
    policy_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> None:
    service.delete_policy(user, workspace_id, policy_id)


@router.get("/activity")
def list_policy_activity(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> list[dict]:
    return service.list_policy_activity(user, workspace_id)
