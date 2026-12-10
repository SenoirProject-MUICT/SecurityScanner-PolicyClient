from typing import Annotated

from fastapi import APIRouter, Header, Query, Request

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.update import StartUpdateInput
from policydesk_api.services import updates as service

router = APIRouter(prefix="/updates", tags=["updates"])


@router.get("")
def get_update_info(
    user: CurrentUser, request: Request, workspace_id: str = Query(min_length=1)
) -> dict:
    return service.get_info(user, workspace_id, request)


@router.get("/history")
def get_version_history(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> dict:
    return service.get_history(user, workspace_id)


@router.post("", status_code=202)
def start_update(
    payload: StartUpdateInput,
    user: CurrentUser,
    request: Request,
    workspace_id: str = Query(min_length=1),
) -> dict:
    return service.start(user, workspace_id, payload.version, request)


@router.get("/progress")
def get_update_progress(request: Request, x_update_token: Annotated[str, Header()]) -> dict:
    return service.progress(x_update_token, request)
