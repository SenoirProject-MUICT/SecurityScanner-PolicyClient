from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.notifications import (
    Category,
    MarkAllInput,
    MarkManyInput,
    MarkOneInput,
    NotificationPreferences,
    NotificationPreferencesInput,
    NotificationRules,
    NotificationRulesInput,
)
from policydesk_api.services import notifications as service

router = APIRouter(prefix="/me/notifications", tags=["notifications"])


@router.get("")
def list_notifications(
    user: CurrentUser,
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
    unread: bool = False,
    category: Category | None = None,
    workspace_id: Annotated[UUID | None, Query(alias="workspaceId")] = None,
) -> dict:
    return service.list_notifications(
        user,
        limit=limit,
        cursor=cursor,
        unread=unread,
        category=category,
        workspace_id=str(workspace_id) if workspace_id else None,
    )


@router.get("/unread-count")
def unread_count(user: CurrentUser) -> dict:
    return service.unread_count(user)


@router.post("/mark-read")
def mark_read(payload: MarkManyInput, user: CurrentUser) -> dict:
    return service.mark_many(user, payload)


@router.post("/mark-all-read")
def mark_all_read(payload: MarkAllInput, user: CurrentUser) -> dict:
    return service.mark_all(user, payload)


@router.patch("/{notification_id}")
def mark_one(notification_id: UUID, payload: MarkOneInput, user: CurrentUser) -> dict:
    return service.mark_one(user, str(notification_id), payload)


workspace_router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["notifications"])


@router.get("/preferences")
def get_preferences(user: CurrentUser) -> NotificationPreferences:
    return service.get_preferences(user)


@router.put("/preferences")
def put_preferences(
    payload: NotificationPreferencesInput, user: CurrentUser
) -> NotificationPreferences:
    return service.put_preferences(user, payload)


@workspace_router.get("/notification-rules", response_model=NotificationRules)
def get_workspace_rules(workspace_id: UUID, user: CurrentUser) -> dict:
    return service.get_workspace_rules(user, str(workspace_id))


@workspace_router.put("/notification-rules", response_model=NotificationRules)
def put_workspace_rules(
    workspace_id: UUID, payload: NotificationRulesInput, user: CurrentUser
) -> dict:
    """Upsert the submitted event rules and return the full workspace configuration."""
    return service.put_workspace_rules(user, str(workspace_id), payload)
