from uuid import UUID

from fastapi import APIRouter, HTTPException, Response

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.api.v1.routes.scanner_repository import _connection, _linked_repo
from policydesk_api.core.permissions import require_security_admin_or_owner
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.schemas.scanner_setup import (
    SetupChoices,
    SetupPreview,
    SetupPullRequest,
    SetupSuggestions,
)
from policydesk_api.services import scanner_setup

router = APIRouter(
    prefix="/repositories/{repository_id}/scanner/setup",
    tags=["scanner"],
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Only workspace owners and security admins can set up the scanner"},
        404: {"description": "Linked repository not found"},
    },
)
SETUP_ROLE = "Only workspace owners and security admins can set up the scanner."


def _target(user: CurrentUser, workspace_id: UUID, repository_id: UUID) -> tuple[dict, dict]:
    workspace = str(workspace_id)
    require_security_admin_or_owner(user.supabase, workspace, user.id, SETUP_ROLE)
    repo = _linked_repo(user, workspace, repository_id)
    connection = _connection(user, repo)
    if not connection or connection["status"] != "active":
        raise HTTPException(
            409,
            {
                "code": "app_access_lost",
                "fix": "Reconnect the GitHub App and allow it to read this repository.",
            },
        )
    return connection, repo


@router.get("", summary="Read the open scanner setup pull request, if any")
def current_setup_pull_request(
    repository_id: UUID, workspace_id: UUID, user: CurrentUser
) -> SetupPullRequest | None:
    _, repo = _target(user, workspace_id, repository_id)
    return scanner_setup.current(user.supabase, repo)


@router.get("/suggestions", summary="Suggest skill and knowledge folders from the repository")
def suggest_setup_folders(
    repository_id: UUID, workspace_id: UUID, user: CurrentUser
) -> SetupSuggestions:
    connection, repo = _target(user, workspace_id, repository_id)
    return scanner_setup.suggestions(connection, repo)


@router.post(
    "/preview",
    summary="Preview the files the setup pull request would add or change",
    responses={422: {"description": "A glob, mode or version is not valid"}},
)
def preview_setup(
    repository_id: UUID, workspace_id: UUID, body: SetupChoices, user: CurrentUser
) -> SetupPreview:
    connection, repo = _target(user, workspace_id, repository_id)
    return scanner_setup.preview(user.supabase, connection, repo, body)


@router.post(
    "/pull-request",
    status_code=201,
    summary="Open the scanner setup pull request",
    responses={
        200: {"description": "A setup pull request is already open and is returned unchanged"},
        409: {
            "description": "GitHub permission missing, GitHub refused the change, a setup is already "
            "being opened, the files already match, or the scanner is not available for this organization"
        },
        422: {"description": "A glob, mode or version is not valid"},
        502: {"description": "GitHub could not be reached"},
    },
)
def open_setup_pull_request(
    repository_id: UUID,
    workspace_id: UUID,
    body: SetupChoices,
    user: CurrentUser,
    response: Response,
) -> SetupPullRequest:
    connection, repo = _target(user, workspace_id, repository_id)
    result, created = scanner_setup.open_pull_request(
        get_admin_client(), user, connection, repo, body
    )
    if not created:
        response.status_code = 200
    return result
