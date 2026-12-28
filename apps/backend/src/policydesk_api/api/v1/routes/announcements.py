"""API routes for KAN-122 (B3) workspace and server-wide announcements."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.announcements import (
    AnnouncementAcknowledgeInput,
    AnnouncementAcknowledgeResponse,
    AnnouncementCreateInput,
    AnnouncementCurrentListResponse,
    AnnouncementListResponse,
    AnnouncementResponse,
    AnnouncementUpdateInput,
    PlatformAnnouncementConfirmationsResponse,
    WorkspaceAnnouncementConfirmationsResponse,
)
from policydesk_api.services import announcements as service

workspace_router = APIRouter(
    prefix="/workspaces/{workspace_id}/announcements",
    tags=["announcements"],
)

platform_router = APIRouter(
    prefix="/platform/announcements",
    tags=["platform", "announcements"],
)

me_router = APIRouter(
    prefix="/me/announcements",
    tags=["announcements"],
)


# --- Workspace announcements ---


@workspace_router.get("", response_model=AnnouncementListResponse)
def list_workspace_announcements(
    workspace_id: UUID,
    user: CurrentUser,
    include_ended: Annotated[bool, Query(alias="includeEnded")] = True,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> dict:
    return service.list_workspace_announcements(
        user, str(workspace_id), include_ended=include_ended, limit=limit
    )


@workspace_router.post("", status_code=201, response_model=AnnouncementResponse)
def create_workspace_announcement(
    workspace_id: UUID,
    payload: AnnouncementCreateInput,
    user: CurrentUser,
) -> dict:
    return service.create_workspace_announcement(user, str(workspace_id), payload)


@workspace_router.get("/{announcement_id}", response_model=AnnouncementResponse)
def get_workspace_announcement(
    workspace_id: UUID,
    announcement_id: UUID,
    user: CurrentUser,
) -> dict:
    return service.get_workspace_announcement(user, str(workspace_id), str(announcement_id))


@workspace_router.patch("/{announcement_id}", response_model=AnnouncementResponse)
def update_workspace_announcement(
    workspace_id: UUID,
    announcement_id: UUID,
    payload: AnnouncementUpdateInput,
    user: CurrentUser,
) -> dict:
    return service.update_workspace_announcement(
        user, str(workspace_id), str(announcement_id), payload
    )


@workspace_router.post("/{announcement_id}/end", response_model=AnnouncementResponse)
def end_workspace_announcement(
    workspace_id: UUID,
    announcement_id: UUID,
    user: CurrentUser,
) -> dict:
    return service.end_workspace_announcement(user, str(workspace_id), str(announcement_id))


@workspace_router.delete("/{announcement_id}", status_code=204)
def delete_workspace_announcement(
    workspace_id: UUID,
    announcement_id: UUID,
    user: CurrentUser,
) -> Response:
    service.delete_workspace_announcement(user, str(workspace_id), str(announcement_id))
    return Response(status_code=204)


@workspace_router.get(
    "/{announcement_id}/confirmations",
    response_model=WorkspaceAnnouncementConfirmationsResponse,
)
def get_workspace_announcement_confirmations(
    workspace_id: UUID,
    announcement_id: UUID,
    user: CurrentUser,
) -> dict:
    return service.get_workspace_confirmations(user, str(workspace_id), str(announcement_id))


# --- Platform (server-wide) announcements ---


@platform_router.get("", response_model=AnnouncementListResponse)
def list_platform_announcements(
    user: CurrentUser,
    include_ended: Annotated[bool, Query(alias="includeEnded")] = True,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> dict:
    return service.list_platform_announcements(user, include_ended=include_ended, limit=limit)


@platform_router.post("", status_code=201, response_model=AnnouncementResponse)
def create_platform_announcement(
    payload: AnnouncementCreateInput,
    user: CurrentUser,
) -> dict:
    return service.create_platform_announcement(user, payload)


@platform_router.patch("/{announcement_id}", response_model=AnnouncementResponse)
def update_platform_announcement(
    announcement_id: UUID,
    payload: AnnouncementUpdateInput,
    user: CurrentUser,
) -> dict:
    return service.update_platform_announcement(user, str(announcement_id), payload)


@platform_router.post("/{announcement_id}/end", response_model=AnnouncementResponse)
def end_platform_announcement(
    announcement_id: UUID,
    user: CurrentUser,
) -> dict:
    return service.end_platform_announcement(user, str(announcement_id))


@platform_router.delete("/{announcement_id}", status_code=204)
def delete_platform_announcement(
    announcement_id: UUID,
    user: CurrentUser,
) -> Response:
    service.delete_platform_announcement(user, str(announcement_id))
    return Response(status_code=204)


@platform_router.get(
    "/{announcement_id}/confirmations",
    response_model=PlatformAnnouncementConfirmationsResponse,
)
def get_platform_announcement_confirmations(
    announcement_id: UUID,
    user: CurrentUser,
) -> dict:
    return service.get_platform_confirmations(user, str(announcement_id))


# --- Signed-in person's announcements ---


@me_router.get("", response_model=AnnouncementCurrentListResponse)
def list_current_announcements(
    user: CurrentUser,
    workspace_id: Annotated[UUID | None, Query(alias="workspaceId")] = None,
    limit: Annotated[int, Query(ge=1, le=50)] = 50,
) -> dict:
    return service.list_current_announcements(
        user, workspace_id=str(workspace_id) if workspace_id else None, limit=limit
    )


@me_router.get("/{announcement_id}", response_model=AnnouncementResponse)
def get_my_announcement(
    announcement_id: UUID,
    user: CurrentUser,
) -> dict:
    return service.get_my_announcement(user, str(announcement_id))


@me_router.post("/{announcement_id}/acknowledge", response_model=AnnouncementAcknowledgeResponse)
def acknowledge_announcement(
    announcement_id: UUID,
    payload: AnnouncementAcknowledgeInput,
    user: CurrentUser,
) -> dict:
    return service.acknowledge(user, str(announcement_id), payload.version)
