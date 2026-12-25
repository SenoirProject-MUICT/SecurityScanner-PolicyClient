import logging
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request

from policydesk_api.core.audit_actor import record_user
from policydesk_api.core.supabase import create_user_client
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


def get_current_user(
    request: Request, authorization: Annotated[str | None, Header()] = None
) -> AuthenticatedUser:
    request_id = getattr(request.state, "request_id", "unknown")
    if not authorization or not authorization.lower().startswith("bearer "):
        logger.warning(
            "Authentication rejected request_id=%s reason=missing_bearer_token", request_id
        )
        raise HTTPException(status_code=401, detail="Sign in to continue.")
    access_token = authorization[7:].strip()
    try:
        client = create_user_client(access_token)
        response = client.auth.get_user(access_token)
        user = response.user
    except Exception as error:
        logger.warning(
            "Authentication rejected request_id=%s reason=token_validation_failed error_type=%s upstream_status=%s upstream_code=%s",
            request_id,
            type(error).__name__,
            getattr(error, "status", None),
            getattr(error, "code", None),
        )
        raise HTTPException(
            status_code=401, detail="Your session is invalid or expired. Sign in again."
        ) from error
    if not user:
        logger.warning("Authentication rejected request_id=%s reason=no_user_for_token", request_id)
        raise HTTPException(
            status_code=401, detail="Your session is invalid or expired. Sign in again."
        )
    record_user(str(user.id))
    metadata = user.user_metadata or {}
    name = metadata.get("full_name") or metadata.get("name") or (user.email or "").split("@")[0]
    return AuthenticatedUser(
        id=str(user.id),
        email=user.email or "",
        name=str(name or "Policy member"),
        access_token=access_token,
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
    from policydesk_api.services import platform_setup

    if not platform_setup.is_platform_owner(user.id):
        raise HTTPException(status_code=403, detail="Only the Platform owner can do this.")
    return user


PlatformOwner = Annotated[AuthenticatedUser, Depends(require_platform_owner)]
