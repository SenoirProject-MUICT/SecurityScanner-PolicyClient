"""A forgotten password: ask for a link, set a new password with it, and the Platform owner's own
one-time link. None of them signs anyone in."""

import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr
from pydantic.alias_generators import to_camel
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import PlatformOwner
from policydesk_api.api.v1.routes.auth import (
    AuthRejection,
    NewPassword,
    _admin_auth_request,
    _client_address,
)
from policydesk_api.api.v1.routes.platform_email import EmailRoute, _confirm_password
from policydesk_api.core.errors import CodedError
from policydesk_api.services import account_proofs

logger = logging.getLogger("policydesk.api.password_resets")

# EmailRoute: coded errors, a refused body never repeated, and nothing cached.
router = APIRouter(tags=["password recovery"], route_class=EmailRoute)


def _finish(claim: dict, outcome: str) -> str:
    """Never raises: the caller's own answer is the one that matters."""
    try:
        return account_proofs.finish_reset(claim, outcome)
    except Exception:
        # The claim runs out by itself. A saved password already ended the links and sessions.
        logger.warning("Password reset not closed user_id=%s", claim["user"])
        return outcome


class _Input(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, extra="forbid")


class AskInput(_Input):
    email: EmailStr


class CompleteInput(_Input):
    token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)
    new_password: NewPassword = Field(repr=False)


class LinkInput(_Input):
    current_password: SecretStr = Field(min_length=1, max_length=1024)
    email: EmailStr
    note: str | None = Field(default=None, max_length=280)


@router.post("/auth/password-resets", status_code=202)
def ask_for_a_link(payload: AskInput, request: Request) -> dict:
    return account_proofs.request_reset(payload.email, _client_address(request))


@router.post("/auth/password-resets/complete", status_code=204)
async def set_a_new_password(payload: CompleteInput, request: Request) -> None:
    claim = await run_in_threadpool(
        account_proofs.claim_reset, payload.token, _client_address(request)
    )
    try:
        await _admin_auth_request(
            "PUT", f"/admin/users/{claim['user']}", json={"password": payload.new_password}
        )
    except AuthRejection as error:
        # A clear refusal: nothing was written, and the link stays used.
        await run_in_threadpool(_finish, claim, "rejected")
        if error.status_code != 422 and error.error_code != "weak_password":
            logger.warning("Password reset refused by Auth status=%s", error.status_code)
            raise CodedError(
                503,
                "temporarily_unavailable",
                "We couldn’t save your new password. Try again later with a new link.",
            ) from None
        raise CodedError(
            422,
            "password_rejected",
            "This password doesn’t meet the password rules. Ask for a new link and choose a "
            "different one.",
        ) from None
    except BaseException as error:
        # Not awaited, so that a cancelled request still records what is known.
        if _finish(claim, "unknown") == "done":
            return
        if not isinstance(error, Exception):
            raise
        logger.warning("Password reset outcome unknown user_id=%s", claim["user"])
        raise CodedError(
            503,
            "reset_outcome_unknown",
            "We couldn’t check if your new password was saved. Try to sign in with it. If that "
            "doesn’t work, ask for a new link.",
        ) from None
    await run_in_threadpool(_finish, claim, "done")
    logger.info("Password reset completed user_id=%s", claim["user"])


@router.post("/platform/password-reset-links", status_code=201)
async def make_a_reset_link(
    payload: LinkInput,
    request: Request,
    user: PlatformOwner,
    idempotency_key: Annotated[UUID, Header()],
) -> dict:
    await _confirm_password(user, payload.current_password.get_secret_value(), request)
    return await run_in_threadpool(
        account_proofs.create_reset_link, user, payload.email, payload.note, str(idempotency_key)
    )
