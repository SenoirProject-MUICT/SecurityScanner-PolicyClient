"""First-run setup. Every endpoint here answers 404 once the platform has an owner."""

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.services import platform_setup

router = APIRouter(prefix="/setup", tags=["setup"])


class SetupCodeInput(BaseModel):
    code: str = Field(min_length=1, max_length=64)


def _client_address(request: Request) -> str:
    # As for sign-in: the socket peer, or the visitor named by the trusted web server (main.py).
    return request.client.host if request.client else "unknown"


@router.get("")
def get_setup() -> dict:
    if platform_setup.setup_completed():
        raise HTTPException(status_code=404, detail="Not Found")
    return {"setupRequired": True}


@router.post("/verify-code")
def verify_code(payload: SetupCodeInput, request: Request) -> dict:
    # Only a valid code gets this far (check_code raises otherwise), so anonymous visitors learn nothing
    # about whether accounts exist.
    platform_setup.check_code(payload.code, _client_address(request))
    return {"hasAccounts": platform_setup.accounts_exist()}


@router.post("/claim")
def claim(payload: SetupCodeInput, request: Request, user: CurrentUser) -> dict:
    platform_setup.claim(user.id, payload.code, _client_address(request))
    return {"isPlatformOwner": True, "setupCompleted": True}
