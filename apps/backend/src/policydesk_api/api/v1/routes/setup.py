"""First-run setup. Every endpoint here answers 404 once the platform has an owner."""

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.services import platform_setup

router = APIRouter(prefix="/setup", tags=["setup"])


class SetupCodeInput(BaseModel):
    code: str = Field(min_length=1, max_length=64)


def _client_address(request: Request) -> str:
    # The socket peer, as for sign-in: proxy headers are not trusted.
    return request.client.host if request.client else "unknown"


@router.get("")
def get_setup() -> dict:
    if platform_setup.setup_completed():
        raise HTTPException(status_code=404, detail="Not Found")
    return {"setupRequired": True}


@router.post("/verify-code", status_code=204)
def verify_code(payload: SetupCodeInput, request: Request) -> None:
    platform_setup.check_code(payload.code, _client_address(request))


@router.post("/claim")
def claim(payload: SetupCodeInput, request: Request, user: CurrentUser) -> dict:
    platform_setup.claim(user.id, payload.code, _client_address(request))
    return {"isPlatformOwner": True, "setupCompleted": True}
