"""API routes for KAN-139 (B2) workspace Slack and Discord webhook channels."""

from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.notification_channels import (
    ChannelCreateInput,
    ChannelTestCandidateInput,
    ChannelTestResultResponse,
    ChannelUpdateInput,
    ChannelWebhookReplaceInput,
    NotificationChannelListResponse,
    NotificationChannelResponse,
)
from policydesk_api.services import notification_channels as service

_CODES = {
    401: "sign_in_required",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    429: "rate_limited",
    503: "temporarily_unavailable",
}


class NotificationChannelRoute(APIRoute):
    """Never echo rejected webhook input and never cache channel responses."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def answer(request: Request):
            try:
                response = await handler(request)
            except RequestValidationError as error:
                fields = [
                    {
                        "path": ".".join(str(part) for part in item["loc"][1:]),
                        "message": (
                            "This field is required."
                            if item["type"] == "missing"
                            else "Check this value."
                        ),
                    }
                    for item in error.errors()
                ]
                response = JSONResponse(
                    {
                        "detail": "Check the highlighted fields.",
                        "code": "validation_error",
                        "fields": fields,
                    },
                    status_code=422,
                )
            except HTTPException as error:
                code = getattr(error, "code", None) or _CODES.get(error.status_code)
                if code is None:
                    raise
                response = JSONResponse(
                    {"detail": error.detail, "code": code},
                    status_code=error.status_code,
                )
                response.headers.update(error.headers or {})
            response.headers["Cache-Control"] = "no-store"
            return response

        return answer


router = APIRouter(
    prefix="/workspaces/{workspace_id}/notification-channels",
    tags=["notification channels"],
    route_class=NotificationChannelRoute,
)


@router.get("", response_model=NotificationChannelListResponse)
def list_channels(workspace_id: UUID, user: CurrentUser) -> dict:
    return service.list_channels(user, str(workspace_id))


@router.post("/test", response_model=ChannelTestResultResponse)
def test_candidate_webhook(
    workspace_id: UUID,
    payload: ChannelTestCandidateInput,
    user: CurrentUser,
) -> dict:
    return service.test_candidate_webhook(user, str(workspace_id), payload)


@router.post("", status_code=201, response_model=NotificationChannelResponse)
def create_channel(
    workspace_id: UUID,
    payload: ChannelCreateInput,
    user: CurrentUser,
) -> dict:
    return service.create_channel(user, str(workspace_id), payload)


@router.get("/{channel_id}", response_model=NotificationChannelResponse)
def get_channel(workspace_id: UUID, channel_id: UUID, user: CurrentUser) -> dict:
    return service.get_channel(user, str(workspace_id), str(channel_id))


@router.post("/{channel_id}/test", response_model=ChannelTestResultResponse)
def test_saved_channel(workspace_id: UUID, channel_id: UUID, user: CurrentUser) -> dict:
    return service.test_saved_channel(user, str(workspace_id), str(channel_id))


@router.patch("/{channel_id}", response_model=NotificationChannelResponse)
def update_channel(
    workspace_id: UUID,
    channel_id: UUID,
    payload: ChannelUpdateInput,
    user: CurrentUser,
) -> dict:
    return service.update_channel(user, str(workspace_id), str(channel_id), payload)


@router.post("/{channel_id}/pause", response_model=NotificationChannelResponse)
def pause_channel(workspace_id: UUID, channel_id: UUID, user: CurrentUser) -> dict:
    return service.pause_channel(user, str(workspace_id), str(channel_id))


@router.post("/{channel_id}/resume", response_model=NotificationChannelResponse)
def resume_channel(workspace_id: UUID, channel_id: UUID, user: CurrentUser) -> dict:
    return service.resume_channel(user, str(workspace_id), str(channel_id))


@router.put("/{channel_id}/webhook", response_model=NotificationChannelResponse)
def replace_webhook(
    workspace_id: UUID,
    channel_id: UUID,
    payload: ChannelWebhookReplaceInput,
    user: CurrentUser,
) -> dict:
    return service.replace_webhook(user, str(workspace_id), str(channel_id), payload)


@router.delete("/{channel_id}", status_code=204)
def delete_channel(workspace_id: UUID, channel_id: UUID, user: CurrentUser) -> Response:
    service.delete_channel(user, str(workspace_id), str(channel_id))
    return Response(status_code=204)
