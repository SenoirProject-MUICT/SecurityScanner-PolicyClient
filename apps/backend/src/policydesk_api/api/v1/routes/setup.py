"""First-run setup. Every endpoint here answers 404 once the platform has an owner."""

import logging
from uuid import uuid4

import httpx
from fastapi import APIRouter, HTTPException, Request
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.api.v1.routes import auth

# Stable codes, refused values never repeated back, nothing cached.
from policydesk_api.api.v1.routes.platform_email import EmailRoute as RedactedRoute
from policydesk_api.core.errors import CodedError
from policydesk_api.services import admission, maintenance, platform_setup

logger = logging.getLogger("policydesk.api.setup")

UNREADABLE = (APIError, httpx.HTTPError, RuntimeError)

router = APIRouter(prefix="/setup", tags=["setup"])


class SetupCodeInput(BaseModel):
    code: str = Field(min_length=1, max_length=64)


class OwnerAccountInput(auth.SignUpInput):
    code: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=8)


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


async def create_owner_account(payload: OwnerAccountInput, request: Request) -> dict:
    """Create the first account and make it the Platform owner, with the setup code as authority.

    Works while registration is closed: the reservation admits this one account, and the database
    claims the platform in the same transaction that inserts it."""
    code_hash = await run_in_threadpool(_checked_code, payload.code, _client_address(request))
    user_id = str(uuid4())
    await run_in_threadpool(
        admission.reserve_setup, user_id, payload.email, str(uuid4()), code_hash
    )
    try:
        await auth._admin_auth_request(
            "POST",
            "/admin/users",
            json={
                "id": user_id,
                "email": payload.email,
                "password": payload.password,
                "email_confirm": True,
                "user_metadata": {"full_name": payload.name.strip()},
            },
        )
    except (HTTPException, httpx.HTTPError) as error:
        raise await run_in_threadpool(_refusal, error) from error
    maintenance.invalidate_owner_cache()
    logger.info("Platform owner created user_id=%s", user_id)

    try:
        data = await auth._auth_request(
            "POST",
            "/token?grant_type=password",
            json={"email": payload.email, "password": payload.password},
        )
        session = await auth._session_with_avatar(data, request)
    except (HTTPException, httpx.HTTPError) as error:
        raise CodedError(
            503, "auth_session_unavailable", "Your account is ready. Sign in to continue."
        ) from error
    return session | {
        "isPlatformOwner": True,
        "nextStep": "registration",
    }


router.add_api_route(
    "/owner-account",
    create_owner_account,
    methods=["POST"],
    status_code=201,
    route_class_override=RedactedRoute,
)


def _setup_closed() -> CodedError:
    return CodedError(404, "setup_closed", "Setup is already finished. Sign in to continue.")


def _account_unavailable() -> CodedError:
    return CodedError(
        503, "temporarily_unavailable", "Zentra cannot create the account right now. Try again."
    )


def _setup_unreadable(error: Exception) -> CodedError:
    # Only the reason: a database error can quote the row it refused.
    reason = getattr(error, "code", None) or type(error).__name__
    logger.warning("Could not read the setup record: %s", reason)
    return _account_unavailable()


def _checked_code(code: str, address: str) -> str:
    try:
        return platform_setup.check_code(code, address)
    except HTTPException as error:
        if error.status_code == 404:
            raise _setup_closed() from error
        if error.status_code == 400:
            raise CodedError(400, "setup_code_invalid", error.detail) from error
        raise
    except UNREADABLE as error:
        raise _setup_unreadable(error) from error


def _refusal(error: Exception) -> CodedError:
    """Why Auth did not create the owner, in words the person can act on."""
    try:
        completed = platform_setup.setup_completed()
    except UNREADABLE as unreadable:
        return _setup_unreadable(unreadable)
    if completed:
        return _setup_closed()
    if isinstance(error, HTTPException) and error.status_code == 422:
        if "already" in str(error.detail).lower():
            return CodedError(
                409,
                "account_unavailable",
                "An account with this email already exists. Sign in and enter the setup code.",
            )
        return CodedError(422, "password_rejected", str(error.detail))
    return _account_unavailable()
