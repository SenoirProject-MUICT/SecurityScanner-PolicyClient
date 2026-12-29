import logging
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request

from policydesk_api.core.audit_actor import record_user
from policydesk_api.core.supabase import create_user_client
from policydesk_api.services import device_sessions as sessions
from supabase import Client

logger = logging.getLogger("policydesk.api.auth")


@dataclass(frozen=True)
class AuthenticatedUser:
    id: str
    email: str
    name: str
    access_token: str
    supabase: Client
    created_at: str | None = None
    session_id: str = ""


def bearer(authorization: str | None) -> str:
    if (
        not authorization
        or not authorization.lower().startswith("bearer ")
        or not authorization[7:].strip()
    ):
        raise sessions.SessionError(401, "sign_in_required", "Sign in to continue.")
    return authorization[7:].strip()


def verified_account(request: Request, access_token: str):
    request_id = getattr(request.state, "request_id", "unknown")
    try:
        client = create_user_client(access_token)
        response = client.auth.get_user(access_token)
        user = response.user if response else None
    except Exception as error:
        logger.warning(
            "Authentication rejected request_id=%s reason=token_validation_failed error_type=%s upstream_status=%s upstream_code=%s",
            request_id,
            type(error).__name__,
            getattr(error, "status", None),
            getattr(error, "code", None),
        )
        status = getattr(error, "status", getattr(error, "status_code", None))
        if status in (400, 401, 403, 404) or isinstance(error, ValueError):
            raise sessions.invalid_session() from error
        raise sessions.unavailable() from error
    if not user:
        raise sessions.invalid_session()
    return client, user


def get_current_user(
    request: Request, authorization: Annotated[str | None, Header()] = None
) -> AuthenticatedUser:
    access_token = bearer(authorization)
    client, user = verified_account(request, access_token)
    session_id = sessions.require_live(access_token, str(user.id))
    record_user(str(user.id))
    metadata = user.user_metadata or {}
    name = metadata.get("full_name") or metadata.get("name") or (user.email or "").split("@")[0]
    return AuthenticatedUser(
        id=str(user.id),
        email=user.email or "",
        name=str(name or "Policy member"),
        access_token=access_token,
        session_id=session_id,
        supabase=client,
        created_at=_iso(getattr(user, "created_at", None)),
    )


def _iso(value: object) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


CurrentUser = Annotated[AuthenticatedUser, Depends(get_current_user)]


def require_platform_owner(user: CurrentUser) -> AuthenticatedUser:
    """For platform-wide Administration endpoints. Everyone else, including workspace Owners, gets
    403. Being the Platform owner grants no access to any workspace's data."""
    from policydesk_api.services import platform_setup, two_step

    if not platform_setup.is_platform_owner(user.id):
        raise HTTPException(status_code=403, detail="Only the Platform owner can do this.")
    two_step.enforce_platform_mfa(user.id)
    return user


PlatformOwner = Annotated[AuthenticatedUser, Depends(require_platform_owner)]
