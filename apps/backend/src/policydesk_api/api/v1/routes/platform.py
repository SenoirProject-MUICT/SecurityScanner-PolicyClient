"""Platform-wide endpoints. Administration endpoints added here depend on PlatformOwner (403 for
everyone else); /platform/me is the one any signed-in user may read, so the client knows its role."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import AuthenticatedUser, CurrentUser, PlatformOwner
from policydesk_api.api.v1.routes.auth import CREDENTIAL_REJECTIONS, discard_session, verify_sign_in
from policydesk_api.core.config import get_settings
from policydesk_api.repositories import platform_setup as repository
from policydesk_api.schemas.repository import StartPlatformGithubAppInput
from policydesk_api.schemas.update import StartUpdateInput
from policydesk_api.services import (
    administration,
    feature_flags,
    github_app_setup,
    github_health,
    maintenance,
    updates,
)


class PlatformRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def redact_validation_errors(request: Request):
            try:
                return await handler(request)
            except RequestValidationError as error:
                # Validation errors can otherwise echo submitted passwords and notes.
                raise RequestValidationError(
                    [{key: item[key] for key in ("type", "loc", "msg")} for item in error.errors()]
                ) from error

        return redact_validation_errors


router = APIRouter(prefix="/platform", tags=["platform"], route_class=PlatformRoute)


AuditArea = Literal[
    "update",
    "github",
    "limits",
    "owner",
    "flags",
    "maintenance",
    "scanner",
    "email",
    "accounts",
    "announcements",
]


class TransferInput(BaseModel):
    email: EmailStr
    password: SecretStr = Field(min_length=1, max_length=1024)


class RateLimitsInput(BaseModel):
    values: dict
    version: int = Field(strict=True, ge=1, le=2**31 - 1)
    note: str | None = Field(default=None, max_length=280)


class FlagInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = Field(strict=True)
    note: str | None = Field(default=None, max_length=280)


class MaintenanceInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    enabled: bool = Field(strict=True)
    message: str = Field(max_length=1000)
    back_at: datetime | None = Field(default=None, alias="backAt")
    note: str | None = Field(default=None, max_length=280)
    version: int = Field(strict=True, ge=1, le=2**31 - 1)


async def password_matches(user: AuthenticatedUser, password: str, request: Request) -> bool:
    """Whether this is the signed-in person's current password, under the sign-in attempt limits."""
    try:
        credentials = await verify_sign_in(user.email, password, request)
    except HTTPException as error:
        if error.status_code in CREDENTIAL_REJECTIONS:
            return False
        raise
    await discard_session(credentials)
    return credentials.get("user", {}).get("id") == user.id


@router.get("/me")
def get_platform_me(user: CurrentUser) -> dict:
    owner = repository.read().owner_id
    return {
        "isPlatformOwner": owner is not None and owner == user.id,
        "setupCompleted": owner is not None,
    }


@router.get("/server")
def get_server(user: PlatformOwner) -> dict:
    """How this copy is installed and the addresses it is reached at."""
    settings = get_settings()
    return {
        "installKind": settings.install_kind,
        "connection": settings.connection,
        "appUrl": settings.app_base_url.rstrip("/"),
        "apiUrl": settings.api_base_url.rstrip("/") + settings.api_prefix,
        "githubApp": github_app_setup.public_addresses(
            settings.app_base_url, settings.api_base_url
        ),
    }


@router.post("/github/app/manifest")
def start_github_app_setup(payload: StartPlatformGithubAppInput, user: PlatformOwner) -> dict:
    """Start the server-wide GitHub App manifest flow."""
    administration.limit_write(user)
    return github_app_setup.start_for_platform(
        user,
        payload.target,
        payload.organization,
        replace=payload.replace,
        confirm_slug=payload.confirm_slug,
    )


@router.get("/owner")
def get_owner(user: PlatformOwner) -> dict:
    return administration.transfer(user, "owner")


@router.post("/owner/transfers", status_code=201)
async def request_transfer(payload: TransferInput, request: Request, user: PlatformOwner) -> dict:
    administration.limit_transfer(user)
    if not await password_matches(user, payload.password.get_secret_value(), request):
        raise HTTPException(400, "Current password is incorrect.")
    return await run_in_threadpool(administration.transfer, user, "create", email=payload.email)


@router.delete("/owner/transfers/{transfer_id}", status_code=204)
def cancel_transfer(transfer_id: UUID, user: PlatformOwner) -> None:
    administration.limit_write(user)
    administration.transfer(user, "cancel", transfer_id=str(transfer_id))


@router.get("/audit")
def get_audit(
    user: PlatformOwner,
    area: AuditArea,
    limit: int = Query(5, ge=1, le=50),
    before: int | None = Query(None, ge=1, le=2**63 - 1),
) -> dict:
    if area == "owner":
        administration.transfer(user, "owner")
    return administration.audit(area, limit, before)


@router.get("/rate-limits")
def get_rate_limits(user: PlatformOwner) -> dict:
    return administration.get_limits()


@router.put("/rate-limits")
def set_rate_limits(payload: RateLimitsInput, user: PlatformOwner) -> dict:
    administration.limit_write(user)
    return administration.change_limits(user, payload.values, payload.version, payload.note)


@router.delete("/rate-limits")
def reset_rate_limits(user: PlatformOwner) -> dict:
    administration.limit_write(user)
    return administration.change_limits(user, {}, None, None)


@router.get("/update")
def get_update(user: PlatformOwner, request: Request) -> dict:
    return updates.platform_info(request)


@router.post("/update/check")
def check_update(user: PlatformOwner, request: Request) -> dict:
    administration.limit_update_check(user)
    return updates.check_platform_release(user, request)


@router.post("/update", status_code=202)
def start_update(payload: StartUpdateInput, user: PlatformOwner, request: Request) -> dict:
    administration.limit_write(user)
    return updates.start_platform(user, payload.version, request)


@router.delete("/update")
def cancel_update(
    user: PlatformOwner,
    request: Request,
    x_update_token: Annotated[str | None, Header()] = None,
) -> dict:
    administration.limit_write(user)
    return updates.cancel_platform(user, request, x_update_token)


@router.get("/github")
def get_github(user: PlatformOwner) -> dict:
    return github_health.details()


@router.get("/flags")
def get_flags(user: PlatformOwner) -> list[dict]:
    return feature_flags.list_platform_flags()


@router.put("/flags/{key}")
def set_flag(key: str, payload: FlagInput, user: PlatformOwner) -> dict:
    administration.limit_write(user)
    return feature_flags.set_flag(user, key, payload.enabled, payload.note)


@router.get("/maintenance")
def get_maintenance(user: PlatformOwner) -> dict:
    return maintenance.get_platform_maintenance()


@router.put("/maintenance")
def set_maintenance(payload: MaintenanceInput, user: PlatformOwner) -> dict:
    administration.limit_write(user)
    return maintenance.set_maintenance(
        user,
        enabled=payload.enabled,
        message=payload.message,
        back_at=payload.back_at,
        note=payload.note,
        version=payload.version,
    )
