from typing import Any

from fastapi import APIRouter

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.email_invites import MembersReply
from policydesk_api.schemas.workspace import WorkspaceAction
from policydesk_api.services.workspace_members import execute_workspace_member_action

router = APIRouter(prefix="/workspace-members", tags=["workspace members"])


@router.post(
    "",
    responses={
        200: {
            "description": "MembersReply for list-members. Other actions return their own result.",
            "model": MembersReply | dict[str, Any],
        }
    },
)
def workspace_member_action(payload: WorkspaceAction, user: CurrentUser) -> dict[str, Any]:
    return execute_workspace_member_action(payload, user)
