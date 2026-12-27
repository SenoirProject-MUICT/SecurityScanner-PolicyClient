import logging
from typing import Literal

import httpx
from fastapi import APIRouter, Response
from pydantic import BaseModel

from policydesk_api.core.config import get_settings

router = APIRouter(prefix="/health", tags=["health"])
logger = logging.getLogger("policydesk.api.health")

# Shorter than the database client's own timeout, so a stuck database answers "unavailable".
_DATABASE_TIMEOUT_SECONDS = 3.0


class HealthResponse(BaseModel):
    status: Literal["ok"]


@router.get("", summary="Check API availability")
def get_health() -> HealthResponse:
    return HealthResponse(status="ok")


class ReadinessResponse(BaseModel):
    status: Literal["ok", "unavailable"]


async def _database_answers() -> bool:
    """One small read through the data API, from a table the migrations create."""
    settings = get_settings()
    key = settings.supabase_service_role_key
    if not settings.supabase_url or not key:
        return False
    try:
        async with httpx.AsyncClient(timeout=_DATABASE_TIMEOUT_SECONDS) as client:
            answer = await client.get(
                f"{settings.supabase_url.rstrip('/')}/rest/v1/platform_setup",
                params={"select": "owner_id", "limit": "1"},
                headers={"apikey": key, "Authorization": f"Bearer {key}"},
            )
    except Exception as error:
        logger.warning("Readiness check failed error_type=%s", type(error).__name__)
        return False
    if answer.status_code != 200:
        logger.warning("Readiness check failed status=%s", answer.status_code)
        return False
    return True


# No sign-in, so the answer has no version, address or error detail.
@router.get(
    "/ready",
    summary="Check that the API can reach its database",
    responses={503: {"model": ReadinessResponse, "description": "The database does not answer"}},
)
async def get_ready(response: Response) -> ReadinessResponse:
    if await _database_answers():
        return ReadinessResponse(status="ok")
    response.status_code = 503
    return ReadinessResponse(status="unavailable")
