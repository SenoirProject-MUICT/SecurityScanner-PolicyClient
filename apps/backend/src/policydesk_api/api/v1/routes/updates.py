from typing import Annotated

from fastapi import APIRouter, Header, Query, Request

from policydesk_api.api.dependencies import CurrentUser, PlatformOwner
from policydesk_api.schemas.update import StartUpdateInput
from policydesk_api.services import administration
from policydesk_api.services import updates as service

router = APIRouter(prefix="/updates", tags=["updates"])


@router.get("")
def get_update_info(user: PlatformOwner, request: Request) -> dict:
    return service.get_info(request)


@router.get("/history")
def get_version_history(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> dict:
    return service.get_history(user, workspace_id)


@router.post("", status_code=202)
def start_update(
    payload: StartUpdateInput,
    user: PlatformOwner,
    request: Request,
) -> dict:
    administration.limit_write(user)
    return service.start_platform(user, payload.version, request)


@router.get("/progress")
def get_update_progress(request: Request, x_update_token: Annotated[str, Header()]) -> dict:
    return service.progress(x_update_token, request)
