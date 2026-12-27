from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Path, Query
from fastapi.responses import StreamingResponse

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.policy import (
    ApprovalDecisionInput,
    ErrorResponse,
    PolicyBulkInput,
    PolicyBulkResult,
    PolicyCreateInput,
    PolicyExportInput,
    PolicyPublishInput,
    PolicyStatusInput,
    PolicyUpdateInput,
    PolicyVersionResponse,
    ReviewDecisionInput,
)
from policydesk_api.schemas.policy_reading import (
    PolicyReadConfirmationSettingInput,
    PolicyReadConfirmationSettingResponse,
    PolicyReadConfirmationsReportResponse,
    PolicyReadConfirmationStateResponse,
    PolicyReadConfirmInput,
    PolicyReadConfirmResponse,
    PolicyReadRemindResponse,
)
from policydesk_api.services import policies as service
from policydesk_api.services import policy_export
from policydesk_api.services import policy_reading as reading_service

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


_EXPORT_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "The Markdown file.",
        "content": {"text/markdown": {"schema": {"type": "string"}}},
        "headers": {
            "X-Policy-Count": {
                "description": "Policies in the file.",
                "schema": {"type": "integer"},
            },
            "X-Policies-Missing": {
                "description": "Picked policies that are no longer in this workspace.",
                "schema": {"type": "integer"},
            },
        },
    },
    403: {"model": ErrorResponse, "description": "The caller is not an owner or security admin."},
    404: {"model": ErrorResponse, "description": "There is no policy to export."},
    413: {
        "model": ErrorResponse,
        "description": "More policies, or more history entries, than one file holds.",
    },
    429: {
        "model": ErrorResponse,
        "description": "Too many exports. `Retry-After` says when to try again.",
    },
}


@router.post("/export", responses=_EXPORT_RESPONSES, response_model=None)
def export_policies(
    payload: PolicyExportInput, user: CurrentUser, workspace_id: UUID
) -> StreamingResponse:
    """Policies with their approval history as one Markdown file, for auditors. Recorded in the
    audit log."""
    ids = None if payload.policy_ids is None else [str(value) for value in payload.policy_ids]
    made = policy_export.start_export(user, str(workspace_id), ids, payload.local_date)
    return StreamingResponse(
        made.stream,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{made.filename}"',
            "Content-Length": str(made.size),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Policy-Count": str(made.count),
            "X-Policies-Missing": str(made.missing),
        },
    )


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


# --- Read confirmations ("I have read this", KAN-79) ---


@router.patch(
    "/{policy_id}/read-confirmation",
    response_model=PolicyReadConfirmationSettingResponse,
)
def set_policy_read_confirmation(
    policy_id: UUID,
    payload: PolicyReadConfirmationSettingInput,
    user: CurrentUser,
    workspace_id: Annotated[UUID, Query()],
) -> dict:
    return reading_service.set_read_confirmation_required(
        user, str(workspace_id), str(policy_id), payload.required
    )


@router.get(
    "/{policy_id}/read-confirmation",
    response_model=PolicyReadConfirmationStateResponse,
)
def get_policy_read_confirmation(
    policy_id: UUID,
    user: CurrentUser,
    workspace_id: Annotated[UUID, Query()],
) -> dict:
    return reading_service.get_my_read_confirmation(user, str(workspace_id), str(policy_id))


@router.post(
    "/{policy_id}/read-confirmation/confirm",
    response_model=PolicyReadConfirmResponse,
)
def confirm_policy_read(
    policy_id: UUID,
    payload: PolicyReadConfirmInput,
    user: CurrentUser,
    workspace_id: Annotated[UUID, Query()],
) -> dict:
    return reading_service.confirm_policy_read(
        user, str(workspace_id), str(policy_id), payload.expected_version
    )


@router.get(
    "/{policy_id}/read-confirmations",
    response_model=PolicyReadConfirmationsReportResponse,
)
def list_policy_read_confirmations(
    policy_id: UUID,
    user: CurrentUser,
    workspace_id: Annotated[UUID, Query()],
) -> dict:
    return reading_service.list_read_confirmations(user, str(workspace_id), str(policy_id))


@router.post(
    "/{policy_id}/read-confirmations/remind",
    response_model=PolicyReadRemindResponse,
)
def remind_policy_read_confirmations(
    policy_id: UUID,
    user: CurrentUser,
    workspace_id: Annotated[UUID, Query()],
) -> dict:
    return reading_service.remind_read_confirmations(user, str(workspace_id), str(policy_id))
