"""Creating an account: open sign-up, or with an invitation, a join code or a mailed link."""

import logging
from uuid import uuid4

import httpx
from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.v1.routes import auth
from policydesk_api.core.errors import CodedError
from policydesk_api.core.rate_limit import get_sign_in_limiter, reserve
from policydesk_api.schemas.registration import (
    Accepted,
    Admission,
    LinkPreview,
    LinkRequest,
    LinkToken,
    SignedUp,
)
from policydesk_api.services import registration

logger = logging.getLogger("policydesk.api.registration")

router = APIRouter(prefix="/auth", tags=["authentication"])


class RegisterInput(auth.SignUpInput):
    """The old body, {email, password, name}, stays an open sign-up."""

    admission: Admission | None = None
    emailProofToken: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$", repr=False)


def _peer(request: Request, bucket: str, limit: int) -> str:
    address = request.client.host if request.client else "unknown"
    try:
        reserve(get_sign_in_limiter(), f"{bucket}:{address}", limit, "")
    except HTTPException as error:
        wait = int((error.headers or {})["Retry-After"])
        raise registration.refusal("rate_limited", wait) from error
    return address


@router.post("/sign-up", responses={201: {"model": SignedUp}})
async def sign_up(payload: RegisterInput, request: Request, response: Response) -> dict:
    # Only a credential may reach the privileged create, which confirms the address in Auth.
    plain = payload.admission is None or payload.admission.kind == "open"
    if plain and payload.emailProofToken is None:
        return await auth.sign_up(payload, request)
    result = await _admitted_sign_up(payload, request)
    response.status_code = 201
    return result


async def _admitted_sign_up(payload: RegisterInput, request: Request) -> dict:
    """The database admits exactly one account and writes its membership in Auth's transaction."""
    how = payload.admission or Admission()
    proof = payload.emailProofToken
    if how.kind == "invite" and proof:
        raise CodedError(422, "validation_error", "An invitation link needs no second link.")
    if len(payload.password) < 8:
        raise CodedError(422, "password_rejected", "Use at least 8 characters for the password.")
    peer = _peer(request, "register", 30)
    # Asked before the code is looked at, so this answer says nothing about the code.
    mail_generation = None
    if how.kind == "joinCode" and not proof:
        state, mail_generation = await run_in_threadpool(registration.mail_settings)
        if state == "available":
            raise registration.refusal("email_proof_required")

    credential = None
    if how.kind == "invite":
        credential = registration.proof_digest(how.token or "")
    elif how.kind == "joinCode":
        credential = registration.join_code_hash(how.code or "")
        if not credential:
            raise registration.refusal("admission_unavailable")

    email, name = payload.email.strip().lower(), payload.name.strip()
    user_id, key = str(uuid4()), str(uuid4())
    asked = {
        "purpose": "join" if how.kind == "joinCode" else how.kind,
        "email": email,
        "name": name,
        "credential": credential,
        "proof": registration.proof_digest(proof) if proof else None,
        "peer": registration.proof_digest(peer),
        "userId": user_id,
        "key": key,
        "mailGeneration": mail_generation,
    }
    await run_in_threadpool(registration.admit, "reserve", **asked)
    refused: Exception | None = None
    try:
        await auth._admin_auth_request(
            "POST",
            "/admin/users",
            json={
                "id": user_id,
                "email": email,
                "password": payload.password,
                "email_confirm": True,
                "user_metadata": {"full_name": name},
            },
        )
    except (HTTPException, httpx.HTTPError) as error:
        refused = error

    # The reservation says whether the account exists, even when Auth's answer was lost.
    try:
        outcome = await run_in_threadpool(registration.admit, "done", key=key)
    except Exception as error:
        if refused is None:
            raise _sign_in_instead() from error
        raise
    if not outcome["done"]:
        if refused is None:
            raise _sign_in_instead()
        raise await run_in_threadpool(_why, refused, asked)

    # From here the account exists and its link is used: every failure says to sign in.
    workspace = outcome.get("workspaceId")
    logger.info("Account created user_id=%s mode=%s", user_id, asked["purpose"])
    if workspace and how.kind != "open":
        try:
            await run_in_threadpool(
                registration.welcome, workspace, user_id, name, outcome.get("inviteId")
            )
        except Exception as error:
            logger.warning(
                "Welcome skipped user_id=%s error_type=%s", user_id, type(error).__name__
            )

    try:
        data = await auth._auth_request(
            "POST",
            "/token?grant_type=password",
            json={"email": email, "password": payload.password},
        )
        session = await auth._session_with_avatar(data, request)
    except Exception as error:
        raise _sign_in_instead() from error
    return session | {"workspaceId": workspace, "emailVerified": bool(proof)}


def _sign_in_instead() -> CodedError:
    return CodedError(
        503, "auth_session_unavailable", "Your account is ready. Sign in to continue."
    )


def _why(error: Exception | None, asked: dict) -> Exception:
    """Auth says only that it failed. Ask again what stands in the way."""
    code = getattr(error, "error_code", None)
    if code == "weak_password":
        return CodedError(422, "password_rejected", "Choose a stronger password.")
    try:
        registration.admit("check", **asked)
    except CodedError as refused:
        return refused
    if code in ("email_exists", "user_already_exists"):
        return registration.refusal("account_unavailable")
    return CodedError(
        503, "temporarily_unavailable", "Zentra cannot create the account right now. Try again."
    )


@router.post("/registration-email", status_code=202, response_model=Accepted)
def request_link(body: LinkRequest, request: Request, tasks: BackgroundTasks) -> dict:
    peer = _peer(request, "registration-email", 10)
    if registration.mail_settings()[0] != "available":
        raise CodedError(409, "email_unavailable", "This Zentra cannot send email links.")
    tasks.add_task(
        registration.send_link,
        body.email.strip().lower(),
        body.admission.kind,
        body.admission.code,
        peer,
    )
    return {"accepted": True}


@router.post("/registration-email/inspect", response_model=LinkPreview)
def inspect_link(body: LinkToken, request: Request) -> dict:
    _peer(request, "registration-inspect", 60)
    return registration.inspect_link(body.token)
