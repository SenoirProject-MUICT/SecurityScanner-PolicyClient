from fastapi import APIRouter, Query, Response

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.api_key import ApiKeyInput
from policydesk_api.services import api_keys as service

router = APIRouter(prefix="/api-keys", tags=["api keys"])


@router.get("")
def list_api_keys(
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
    limit: int = Query(service.DEFAULT_LIST_LIMIT, ge=1, le=service.MAX_LIST_LIMIT),
    offset: int = Query(0, ge=0, le=100_000),
) -> list[dict]:
    """One page of the workspace's keys, newest first (never the secret or its hash). Owners
    and security admins only. A page shorter than `limit` is the last one."""
    return service.list_keys(user, workspace_id, limit, offset)


@router.post("", status_code=201)
def create_api_key(
    payload: ApiKeyInput,
    response: Response,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    """Creates a key. The response carries the full key in `key`, this once and never again, so
    no browser, proxy or log tool may keep a copy of it."""
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"
    return service.create_key(
        user, workspace_id, payload.name, payload.scopes, payload.expires_in_days
    )


@router.post("/{key_id}/revoke")
def revoke_api_key(key_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)) -> dict:
    """Revokes a key. It stops working at once; revoking again changes nothing."""
    return service.revoke_key(user, workspace_id, key_id)
