import logging
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    EmailStr,
    Field,
    field_validator,
)
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import CurrentUser, bearer, verified_account
from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.core.picture_links import avatar_link
from policydesk_api.core.rate_limit import (
    get_profile_change_limiter,
    get_sign_in_limiter,
    too_many_attempts,
)
from policydesk_api.schemas.capabilities import Capabilities
from policydesk_api.services import account_passwords as passwords
from policydesk_api.services import account_proofs, admission, capabilities
from policydesk_api.services import device_sessions as sessions

logger = logging.getLogger("policydesk.api.auth")

router = APIRouter(prefix="/auth", tags=["authentication"])

MAX_PASSWORD_UTF8_BYTES = 72
PASSWORD_BYTE_LIMIT_MESSAGE = "Password must be 72 bytes or fewer in UTF-8 (non-Latin characters and emoji use multiple bytes)."


def _within_byte_limit(value: str) -> str:
    if len(value.encode("utf-8")) > MAX_PASSWORD_UTF8_BYTES:
        raise ValueError(PASSWORD_BYTE_LIMIT_MESSAGE)
    return value


# The rules for a password being set: a signed-in change and a reset.
NewPassword = Annotated[str, Field(min_length=8), AfterValidator(_within_byte_limit)]


def _to_camel(value: str) -> str:
    """Auth request bodies use camelCase: refresh_token arrives as refreshToken."""
    return "".join(
        part.capitalize() if index else part for index, part in enumerate(value.split("_"))
    )


class SignInInput(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1)


class SignUpInput(SignInInput):
    name: str = Field(min_length=1, max_length=60)

    @field_validator("password")
    @classmethod
    def validate_password_utf8_bytes(cls, value: str) -> str:
        return _within_byte_limit(value)


class RefreshInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    refresh_token: str = Field(min_length=1)


class ProfileInput(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class ChangePasswordInput(BaseModel):
    """The signed-in account's own password change: {"currentPassword", "newPassword"}."""

    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    current_password: str = Field(min_length=1)
    new_password: NewPassword


class AuthRejection(HTTPException):
    """An Auth refusal that keeps Supabase's machine code, for routes that map it to their own reply."""

    def __init__(self, status_code: int, detail: str, error_code: str | None, error: str | None):
        super().__init__(status_code, detail)
        self.error_code = error_code
        self.error = error


# Upstream answers that mean "wrong credentials"; anything else is not the user's failure.
CREDENTIAL_REJECTIONS = frozenset({400, 401})


def _client_address(request: Request) -> str:
    """The socket peer, not a client-supplied header: uvicorn's proxy-header support is off,
    so an X-Forwarded-For value would be exactly what the caller wants it to be."""
    return request.client.host if request.client else "unknown"


async def _rate_limit_overrides() -> dict:
    from policydesk_api.services.administration import effective_limits

    return await run_in_threadpool(effective_limits)


def _apply_window(limiter, values: dict, default: int) -> None:
    window = values.get("windowMinutes")
    limiter.set_window(window * 60 if window is not None else default)


async def _enforce_maintenance_for_session(data: dict) -> None:
    from policydesk_api.services import maintenance

    state = await run_in_threadpool(maintenance.current_state)
    if not state.enabled:
        return
    user_id = str((data.get("user") or {}).get("id") or "")
    if not await run_in_threadpool(maintenance.is_owner, user_id):
        await discard_session(data)
        raise HTTPException(
            status_code=503,
            detail=maintenance.maintenance_detail(state),
            headers={"Retry-After": maintenance.RETRY_AFTER_SECONDS},
        )


CONFIRM_EMAIL_MESSAGE = "Confirm your email address first, then sign in."
SIGN_IN_FAILED_MESSAGE = "We could not sign you in. Try again."


@router.get("/capabilities")
def get_capabilities(response: Response) -> Capabilities:
    """Public: what the sign-in pages may offer."""
    response.headers["Cache-Control"] = "no-store"
    return capabilities.read()


@router.post("/sign-in", response_model=None)
async def sign_in(payload: SignInInput, request: Request) -> dict | JSONResponse:
    try:
        data = await verify_sign_in(payload.email, payload.password, request)
    except HTTPException as exc:
        if exc.status_code in CREDENTIAL_REJECTIONS:
            raise _sign_in_refusal(exc) from exc
        raise
    await _enforce_maintenance_for_session(data)
    from policydesk_api.services import two_step

    user_id = str((data.get("user") or {}).get("id") or "")
    try:
        gate = await run_in_threadpool(two_step.sign_in_gate, user_id) if user_id else None
    except BaseException:
        await discard_session(data)
        raise
    if gate and (
        gate.get("mustReEnroll")
        or gate.get("enrolled")
        or (not gate.get("enrolled") and gate.get("requiredByPlatform"))
    ):
        token = str(data.get("access_token") or "")
        session_id = sessions.verified_session_id(token, user_id)
        if gate.get("mustReEnroll") or (
            not gate.get("enrolled") and gate.get("requiredByPlatform")
        ):
            pending_token, expires_at = await run_in_threadpool(
                two_step.create_pending_sign_in,
                user_id=user_id,
                session_id=session_id,
                purpose="mfa_re_enroll",
                upstream_tokens=data,
            )
            return JSONResponse(
                status_code=202,
                content={
                    "step": "mfa_re_enroll",
                    "pendingToken": pending_token,
                    "expiresAt": expires_at,
                },
                headers={"Cache-Control": "no-store"},
            )
        pending_token, expires_at = await run_in_threadpool(
            two_step.create_pending_sign_in,
            user_id=user_id,
            session_id=session_id,
            purpose="mfa_verify",
            upstream_tokens=data,
        )
        return JSONResponse(
            status_code=202,
            content={
                "step": "mfa",
                "pendingToken": pending_token,
                "expiresAt": expires_at,
                "methods": ["totp", "backup_code"],
            },
            headers={"Cache-Control": "no-store"},
        )
    return await _session_with_avatar(data, request)


async def verify_sign_in(email: str, password: str, request: Request) -> dict:
    settings = get_settings()
    overrides = await _rate_limit_overrides()
    limiter = get_sign_in_limiter()
    _apply_window(limiter, overrides, settings.rate_limit_window_seconds)
    # Case or surrounding space cannot multiply one account's attempts.
    email_key = f"email:{email.strip().lower()}"
    address = _client_address(request)
    for key, limit in (
        (
            email_key,
            overrides.get("signInFailuresPerEmail", settings.sign_in_failures_per_email),
        ),
        (
            f"addr:{address}",
            overrides.get("signInFailuresPerAddress", settings.sign_in_failures_per_address),
        ),
    ):
        wait = limiter.retry_after(key, limit)
        if wait is not None:
            raise too_many_attempts(wait)
    # Reserve both attempts now, before the upstream await, so a concurrent burst cannot all
    # pass the check above. Only a credential rejection keeps its reservation.
    address_key = f"addr:{address}"
    email_stamp = limiter.record(email_key)
    address_stamp = limiter.record(address_key)
    try:
        data = await _auth_request(
            "POST",
            "/token?grant_type=password",
            json={"email": email, "password": password},
        )
    except HTTPException as error:
        # A wrong password and an unknown email get the same upstream answer, so neither the
        # reply nor the limit reveals anything about accounts. An upstream 5xx or Supabase's
        # own 429 says nothing about the password, so it must not lock the user out.
        if error.status_code not in CREDENTIAL_REJECTIONS:
            limiter.release(email_key, email_stamp)
            limiter.release(address_key, address_stamp)
        raise
    except BaseException:
        limiter.release(email_key, email_stamp)
        limiter.release(address_key, address_stamp)
        raise
    limiter.clear(email_key)
    limiter.release(address_key, address_stamp)
    return data


async def sign_up(payload: SignUpInput, request: Request) -> dict:
    """Open sign-up through Auth itself. The route is in registration.py."""
    await _require_open_registration()
    try:
        data = await _auth_request(
            "POST",
            "/signup",
            json={
                "email": payload.email,
                "password": payload.password,
                "data": {"full_name": payload.name.strip()},
            },
        )
    except HTTPException:
        # If registration closed meanwhile, the database refused and Auth only says that it failed.
        await _require_open_registration()
        raise
    user = data.get("user") or data
    identities = user.get("identities")
    if isinstance(identities, list) and not identities:
        raise HTTPException(
            status_code=409,
            detail="An account with this email may already exist. Try signing in instead.",
        )
    if data.get("access_token"):
        return await _session_with_avatar(data, request)
    return {"user": {**_map_user(user), "avatarUrl": None}, "session": None}


async def _require_open_registration() -> None:
    from starlette.concurrency import run_in_threadpool

    if not await run_in_threadpool(admission.registration_open):
        raise CodedError(
            403,
            "registration_closed",
            "Registration is closed. Ask your Platform owner for access.",
        )


@router.post("/refresh")
async def refresh(payload: RefreshInput) -> dict:
    try:
        data = await _auth_request(
            "POST", "/token?grant_type=refresh_token", json={"refresh_token": payload.refresh_token}
        )
    except HTTPException as exc:
        if exc.status_code in (400, 401, 403):
            raise sessions.invalid_session() from exc
        raise
    await _enforce_maintenance_for_session(data)
    from policydesk_api.services import two_step

    user_id = str((data.get("user") or {}).get("id") or "")
    try:
        gate = await run_in_threadpool(two_step.sign_in_gate, user_id) if user_id else None
    except BaseException:
        await discard_session(data)
        raise
    if gate and (
        gate.get("mustReEnroll") or (not gate.get("enrolled") and gate.get("requiredByPlatform"))
    ):
        await discard_session(data)
        raise CodedError(
            403,
            "mfa_enrollment_required",
            "Turn on two-step sign-in to continue.",
        )
    return await _session_with_avatar(data)


@router.get("/me/sessions")
def list_sessions(
    user: CurrentUser,
    after: Annotated[str | None, Query(max_length=256)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> sessions.Page:
    return sessions.list_devices(user.id, user.session_id, after, limit)


@router.delete("/me/sessions/others")
def revoke_others(user: CurrentUser) -> sessions.Revocation:
    count = sessions.revoke(user.id, user.session_id, None)
    return sessions.Revocation(revokedCount=count)


@router.delete("/me/sessions/{id}", status_code=204)
def revoke_session(id: UUID, user: CurrentUser) -> None:
    sessions.revoke(user.id, user.session_id, id)


@router.get("/me")
def get_me(user: CurrentUser) -> dict:
    return {
        "emailVerified": account_proofs.verified(user),
        "user": {
            "id": user.id,
            "email": user.email,
            "name": user.name,
            "avatarUrl": _own_avatar_url(user.supabase, user.id),
        },
    }


class ConfirmationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)


@router.post("/me/email-confirmation", status_code=202)
def request_confirmation(request: Request, user: CurrentUser) -> dict:
    return account_proofs.confirm(user, _client_address(request))


@router.post("/me/email-confirmation/complete")
def complete_confirmation(request: Request, user: CurrentUser, payload: ConfirmationInput) -> dict:
    return account_proofs.confirm(user, _client_address(request), payload.token)


@router.patch("/me")
async def update_me(payload: ProfileInput, user: CurrentUser) -> dict:
    limiter = get_profile_change_limiter()
    if wait := limiter.retry_after(user.id, get_settings().profile_change_limit):
        raise HTTPException(
            status_code=429,
            detail="Too many profile changes. Try again in a few minutes.",
            headers={"Retry-After": str(wait)},
        )
    limiter.record(user.id)
    token = user.access_token
    data = await _auth_request(
        "PUT", "/user", json={"data": {"full_name": payload.name.strip()}}, access_token=token
    )
    user = _map_user(data)
    user["avatarUrl"] = await _avatar_url_with_token(token, user["id"])
    return {"user": user}


@router.post("/me/password", status_code=204)
async def change_own_password(payload: ChangePasswordInput, user: CurrentUser) -> None:
    """Change the signed-in account's own password.

    This device stays signed in and every other one is signed out: Auth does both when the person's
    own session changes the password. The current password is checked here first, so nothing changes
    unchecked even where Auth does not require it. The request carries no id, so no other account's
    password can be reached.
    """
    if payload.new_password == payload.current_password:
        raise _password_unchanged()
    await _refuse_during_reset(user.id)
    settings = get_settings()
    overrides = await _rate_limit_overrides()
    limiter = get_sign_in_limiter()
    _apply_window(limiter, overrides, settings.rate_limit_window_seconds)
    key = f"user:{user.id}"
    wait = limiter.retry_after(
        key,
        overrides.get("passwordChangeFailuresPerUser", settings.password_change_failures_per_user),
    )
    if wait is not None:
        raise too_many_attempts(wait)
    stamp = limiter.record(key)  # reserved before the await; see sign_in
    proof = None
    try:
        matches = await run_in_threadpool(
            passwords.current_password_matches, user.id, payload.current_password
        )
        if matches is None:
            proof = await _password_grant(user.email, payload.current_password)
        elif not matches:
            raise _wrong_current_password()
    except sessions.SessionError as error:
        if error.code != "current_password_incorrect":
            limiter.release(key, stamp)
        raise
    except BaseException:
        limiter.release(key, stamp)
        raise
    limiter.clear(key)
    if proof is None:
        await _refuse_during_reset(user.id)  # again: a link may have been claimed meanwhile
        if await _change_with_own_session(payload, user.access_token):
            return
    await _change_as_administrator(user.id, payload.new_password, proof)


async def _refuse_during_reset(user_id: str) -> None:
    if await run_in_threadpool(passwords.reset_pending, user_id):
        raise sessions.SessionError(
            409,
            "recovery_in_progress",
            "This password is already being changed. Try again in a few minutes.",
        )


async def _password_grant(email: str, password: str) -> dict:
    """Sign in only to check a password, for a database that cannot check it itself."""
    try:
        return await _auth_request(
            "POST", "/token?grant_type=password", json={"email": email, "password": password}
        )
    except HTTPException as error:
        # One generic answer for a wrong current password; nothing else about the account
        # or the failed attempt is revealed.
        if error.status_code == 400:
            raise _wrong_current_password() from error
        raise


async def _change_with_own_session(payload: ChangePasswordInput, access_token: str) -> bool:
    """False when this Auth wants more than the current password before it will do it."""
    try:
        await _auth_request(
            "PUT",
            "/user",
            json={"password": payload.new_password, "current_password": payload.current_password},
            access_token=access_token,
        )
    except AuthRejection as error:
        if error.error_code == "reauthentication_needed":
            return False
        raise _password_refusal(error) from error
    return True


async def _change_as_administrator(user_id: str, new_password: str, proof: dict | None) -> None:
    """Signs out every device, this one too."""
    logger.warning("Password change signs out every device user_id=%s", user_id)
    try:
        await _refuse_during_reset(user_id)
        await _admin_auth_request("PUT", f"/admin/users/{user_id}", json={"password": new_password})
    except BaseException as error:
        if proof:
            await discard_session(proof)
        if isinstance(error, AuthRejection):
            raise _password_refusal(error) from error
        raise


def _wrong_current_password() -> sessions.SessionError:
    return sessions.SessionError(
        400, "current_password_incorrect", "Current password is incorrect."
    )


def _password_unchanged() -> sessions.SessionError:
    return sessions.SessionError(400, "password_unchanged", "New password must be different.")


def _password_refusal(error: AuthRejection) -> HTTPException:
    """Auth's refusal of a new password, in our own words."""
    if error.error_code in ("current_password_invalid", "current_password_required"):
        return _wrong_current_password()
    if error.error_code == "same_password":
        return _password_unchanged()
    if error.error_code in ("session_not_found", "session_expired", "bad_jwt", "user_not_found"):
        return sessions.invalid_session()
    if error.status_code == 429:
        return error
    return sessions.SessionError(
        422,
        "password_rejected",
        "Choose a different password. This one doesn't meet the password rules.",
    )


async def discard_session(data: dict) -> None:
    """Revoke the session a password check minted when only the check was wanted.

    Best effort: the token never leaves the server, so a failure here is logged, not surfaced."""
    token = data.get("access_token")
    if not token:
        return
    try:
        await _auth_request("POST", "/logout?scope=local", access_token=token)
    except HTTPException:
        logger.warning("Could not revoke the session created by a password check")


@router.post("/sign-out", status_code=204)
async def sign_out(request: Request, authorization: Annotated[str | None, Header()] = None) -> None:
    token = bearer(authorization)
    try:
        _, user = await run_in_threadpool(verified_account, request, token)
    except sessions.SessionError as exc:
        if getattr(exc.__cause__, "code", None) == "session_not_found":
            return
        raise
    # Auth can fall back to global logout when the session claim is absent.
    sessions.verified_session_id(token, str(user.id))
    try:
        await _auth_request("POST", "/logout?scope=local", access_token=token)
    except HTTPException as exc:
        if exc.status_code in (400, 401, 403):
            raise sessions.invalid_session() from exc
        raise sessions.unavailable() from exc


async def _auth_request(
    method: str, path: str, *, json: dict | None = None, access_token: str | None = None
) -> dict[str, Any]:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(status_code=503, detail="Authentication is not configured on the API.")
    headers = {"apikey": settings.supabase_anon_key}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    try:
        async with httpx.AsyncClient(
            base_url=f"{settings.supabase_url}/auth/v1", timeout=20
        ) as client:
            response = await client.request(method, path.lstrip("/"), json=json, headers=headers)
    except httpx.RequestError as exc:
        raise sessions.unavailable() from exc
    if response.is_server_error:
        raise sessions.unavailable()
    if path == "/logout?scope=local" and response.status_code in (401, 403):
        # The session may have ended between verification and logout.
        try:
            body = response.json()
        except ValueError:
            body = None
        if isinstance(body, dict) and body.get("error_code") == "session_not_found":
            return {}
    return _auth_response_data(response)


async def _admin_auth_request(
    method: str, path: str, *, json: dict | None = None
) -> dict[str, Any]:
    """A Supabase Auth call with the service role key: server-side use only, never client requests."""
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        raise HTTPException(status_code=503, detail="Authentication is not configured on the API.")
    headers = {
        "apikey": settings.supabase_service_role_key,
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
    }
    try:
        async with httpx.AsyncClient(
            base_url=f"{settings.supabase_url}/auth/v1", timeout=20
        ) as client:
            response = await client.request(method, path.lstrip("/"), json=json, headers=headers)
    except httpx.RequestError as exc:
        raise sessions.unavailable() from exc
    if response.is_server_error:
        raise sessions.unavailable()
    return _auth_response_data(response)


def _sign_in_refusal(exc: HTTPException) -> sessions.SessionError:
    """The reply for a refused password. Upstream text is never passed through.

    Only a real credential refusal says the email and password do not match. An unconfirmed
    address gets its own stable code. Anything unknown gets the general answer.
    """
    error_code = getattr(exc, "error_code", None)
    error = getattr(exc, "error", None)
    if error_code == "email_not_confirmed":
        return sessions.SessionError(exc.status_code, "email_not_confirmed", CONFIRM_EMAIL_MESSAGE)
    # Older answers have no error_code: they name the refusal in error or description instead.
    is_credential_refusal = error_code == "invalid_credentials" or (
        error_code is None
        and (error == "invalid_grant" or str(exc.detail) == "Invalid login credentials")
    )
    if is_credential_refusal:
        return sessions.SessionError(
            exc.status_code, "invalid_credentials", "Invalid login credentials"
        )
    return sessions.SessionError(exc.status_code, "sign_in_failed", SIGN_IN_FAILED_MESSAGE)


def _auth_response_data(response: httpx.Response) -> dict[str, Any]:
    try:
        data = response.json() if response.content else {}
    except ValueError:
        data = {}
    if not response.is_success:
        detail = str(
            data.get("msg")
            or data.get("message")
            or data.get("error_description")
            or data.get("error")
            or "Authentication request failed."
        )
        if "password" in detail.lower() and "72 characters" in detail.lower():
            detail = PASSWORD_BYTE_LIMIT_MESSAGE
        error_code = data.get("error_code") if isinstance(data, dict) else None
        error = data.get("error") if isinstance(data, dict) else None
        raise AuthRejection(
            response.status_code,
            detail,
            error_code if isinstance(error_code, str) else None,
            error if isinstance(error, str) else None,
        )
    return data if isinstance(data, dict) else {}


def _session(data: dict[str, Any]) -> dict:
    if not data.get("access_token") or not data.get("refresh_token"):
        raise HTTPException(
            status_code=401,
            detail="Authentication did not return a session. Check your email confirmation and try again.",
        )
    user = data.get("user") or {}
    expires_at = data.get("expires_at")
    if not expires_at:
        expires_at = int(
            (datetime.now(UTC) + timedelta(seconds=int(data.get("expires_in", 3600)))).timestamp()
        )
    return {
        "user": _map_user(user),
        "session": {
            "accessToken": data["access_token"],
            "refreshToken": data["refresh_token"],
            "expiresAt": expires_at,
        },
    }


async def _session_with_avatar(data: dict[str, Any], request: Request | None = None) -> dict:
    """A session response that also carries the account's stored avatar, when there is one.

    The avatar lookup is best-effort: a database that has not applied the profiles migration yet
    still signs people in, just without an avatar.
    """
    result = _session(data)
    token = result["session"]["accessToken"]
    label = sessions.device_label(request.headers.get("user-agent", "")) if request else None
    try:
        await run_in_threadpool(
            sessions.require_live, token, result["user"]["id"], label, touch=request is not None
        )
    except sessions.SessionError:
        if request is not None:
            # Never send a grant without a valid session claim to local logout.
            sessions.verified_session_id(token, result["user"]["id"])
            await discard_session(data)
        raise
    user_id = str((data.get("user") or {}).get("id") or "")
    if user_id:
        result["user"]["avatarUrl"] = await _avatar_url_with_token(token, user_id)
    return result


def _map_user(user: dict) -> dict:
    metadata = user.get("user_metadata") or {}
    email = user.get("email") or ""
    return {
        "id": str(user.get("id", "")),
        "email": email,
        "name": metadata.get("full_name")
        or metadata.get("name")
        or email.split("@")[0]
        or "Policy member",
    }


def _own_avatar_url(client: Any, user_id: str) -> str | None:
    """The signed-in account's avatar, read through their own token so row security applies."""
    try:
        response = (
            client.table("profiles").select("avatar_url").eq("id", user_id).maybe_single().execute()
        )
        if response is None:
            return None
        return avatar_link(user_id, response.data.get("avatar_url"))
    except Exception as error:
        logger.warning(
            "Avatar lookup skipped user_id=%s error_type=%s",
            user_id,
            type(error).__name__,
        )
        return None


async def _avatar_url_with_token(access_token: str, user_id: str) -> str | None:
    """Best-effort avatar lookup for session responses, using the fresh access token."""
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_anon_key:
        return None
    try:
        async with httpx.AsyncClient(base_url=settings.supabase_url, timeout=10) as client:
            response = await client.get(
                "/rest/v1/profiles",
                params={"select": "avatar_url", "id": f"eq.{user_id}"},
                headers={
                    "apikey": settings.supabase_anon_key,
                    "Authorization": f"Bearer {access_token}",
                },
            )
        if response.status_code != 200:
            return None
        rows = response.json()
        return avatar_link(user_id, rows[0].get("avatar_url")) if rows else None
    except Exception as error:
        logger.warning(
            "Avatar lookup skipped user_id=%s error_type=%s",
            user_id,
            type(error).__name__,
        )
        return None
