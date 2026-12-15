from fastapi import APIRouter, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.workspace import WorkspaceSettingsInput
from policydesk_api.services import workspace_settings as service

router = APIRouter(prefix="/workspace-settings", tags=["workspace settings"])


@router.get("")
def get_workspace_settings(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> dict:
    return service.get_settings(user, workspace_id)


@router.put("")
def update_workspace_settings(
    payload: WorkspaceSettingsInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return service.update_settings(user, workspace_id, payload.policy_review_enabled)
