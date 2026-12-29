"""API routes for KAN-163 two-step sign-in (TOTP, backup codes) and 24-hour assisted recovery."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import CurrentUser, PlatformOwner
from policydesk_api.api.v1.routes.auth import _client_address, _session_with_avatar
from policydesk_api.api.v1.routes.platform import password_matches
from policydesk_api.core.errors import CodedError
from policydesk_api.schemas.two_step import (
    ActionConfirmationInput,
    ConfirmEnrollmentInput,
    CreateRecoveryInput,
    MfaHelpInput,
    OwnerCancelRecoveryInput,
    PendingCancelInput,
    PendingEnrollConfirmInput,
    PendingVerifyInput,
    ProofInput,
    RecoveryLookupInput,
    RecoveryVetoInput,
    StartEnrollmentInput,
    StepUpVerifyInput,
    UserCancelRecoveryInput,
    WorkspaceMfaInput,
)
from policydesk_api.services import administration, two_step


class MfaRoute(APIRoute):
    """Disable caching and strip submitted values (secrets, codes, passwords) from validation errors."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request):
            try:
                response = await handler(request)
            except RequestValidationError as error:
                fields = [
                    {
                        "path": ".".join(str(part) for part in item["loc"][1:]),
                        "message": "This field is required."
                        if item["type"] == "missing"
                        else "Check this value.",
                    }
                    for item in error.errors()
                ]
                response = JSONResponse(
                    status_code=422,
                    content={
                        "detail": "Check the highlighted fields.",
                        "code": "validation_error",
                        "fields": fields,
                    },
                )
            response.headers["Cache-Control"] = "no-store"
            return response

        return handle


auth_mfa_router = APIRouter(prefix="/auth", tags=["two-step sign-in"], route_class=MfaRoute)
me_mfa_router = APIRouter(prefix="/auth/me", tags=["two-step sign-in"], route_class=MfaRoute)
workspace_mfa_router = APIRouter(
    prefix="/workspaces", tags=["workspace settings"], route_class=MfaRoute
)
platform_recovery_router = APIRouter(
    prefix="/platform/account-recovery",
    tags=["platform account recovery"],
    route_class=MfaRoute,
)


# ---------------------------------------------------------------------------
# Public / pending sign-in MFA endpoints
# ---------------------------------------------------------------------------


@auth_mfa_router.post("/mfa/verify")
async def verify_pending_mfa(payload: PendingVerifyInput, request: Request) -> dict:
    tokens = await two_step.verify_pending_sign_in(
        payload.pending_token,
        payload.code,
        method=payload.method,
        source=_client_address(request),
    )
    return await _session_with_avatar(tokens, request)


@auth_mfa_router.post("/mfa/cancel", status_code=204)
async def cancel_pending_mfa(payload: PendingCancelInput) -> None:
    await two_step.cancel_pending_sign_in(payload.pending_token)


@auth_mfa_router.post("/mfa/enroll/start", status_code=201)
def start_re_enrollment(payload: PendingCancelInput) -> dict:
    return two_step.start_pending_re_enrollment(payload.pending_token)


@auth_mfa_router.post("/mfa/enroll/confirm")
async def confirm_re_enrollment(payload: PendingEnrollConfirmInput, request: Request) -> dict:
    tokens, confirmed = await run_in_threadpool(
        two_step.confirm_pending_re_enrollment,
        payload.pending_token,
        str(payload.enrollment_id),
        payload.code,
        source=_client_address(request),
    )
    session_data = await _session_with_avatar(tokens, request)
    return {**session_data, "backupCodes": confirmed["backupCodes"]}


@auth_mfa_router.post("/mfa-help", status_code=202)
def request_mfa_help(payload: MfaHelpInput, request: Request) -> dict:
    # payload.email is validated for syntax only; never queried or stored.
    del payload
    return two_step.submit_help_request(_client_address(request))


@auth_mfa_router.post("/mfa-recovery/cancel", status_code=204)
def cancel_recovery_via_veto(payload: RecoveryVetoInput) -> None:
    two_step.cancel_by_veto(payload.cancel_token)


# ---------------------------------------------------------------------------
# Self-service TOTP & backup codes endpoints
# ---------------------------------------------------------------------------


@me_mfa_router.get("/mfa")
def get_mfa_status(user: CurrentUser) -> dict:
    return two_step.get_status(user.id)


@me_mfa_router.post("/mfa/confirmation", status_code=201)
async def create_mfa_confirmation(
    payload: ActionConfirmationInput, request: Request, user: CurrentUser
) -> dict:
    return await two_step.create_action_confirmation(
        user,
        action=payload.action,
        current_password=payload.current_password.get_secret_value(),
        code=payload.code,
        method=payload.method,
        source=_client_address(request),
    )


@me_mfa_router.post("/mfa/enroll", status_code=201)
def start_mfa_enrollment(
    user: CurrentUser,
    payload: StartEnrollmentInput | None = None,
) -> dict:
    return two_step.start_enrollment(
        user.id,
        user.email,
        confirmation_token=payload.confirmation_token if payload else None,
    )


@me_mfa_router.post("/mfa/confirm")
def confirm_mfa_enrollment(
    payload: ConfirmEnrollmentInput, request: Request, user: CurrentUser
) -> dict:
    return two_step.confirm_enrollment(
        user.id,
        str(payload.enrollment_id),
        payload.code,
        source=_client_address(request),
    )


@me_mfa_router.post("/mfa/verify")
def verify_mfa_step_up(payload: StepUpVerifyInput, request: Request, user: CurrentUser) -> dict:
    return two_step.verify_proof(
        user.id,
        payload.code,
        method=payload.method,
        source=_client_address(request),
    )


@me_mfa_router.post("/mfa/backup-codes", status_code=201)
def regenerate_backup_codes(payload: ProofInput, request: Request, user: CurrentUser) -> dict:
    return two_step.regenerate_backup_codes(
        user,
        code=payload.code,
        confirmation_token=payload.confirmation_token,
        source=_client_address(request),
    )


@me_mfa_router.post("/mfa/disable", status_code=204)
def disable_mfa(payload: ProofInput, request: Request, user: CurrentUser) -> None:
    two_step.disable_mfa(
        user,
        code=payload.code,
        confirmation_token=payload.confirmation_token,
        source=_client_address(request),
    )


@me_mfa_router.post("/mfa-recovery/cancel", status_code=204)
def user_cancel_recovery(payload: UserCancelRecoveryInput, user: CurrentUser) -> None:
    two_step.cancel_by_user(
        user,
        request_id=str(payload.case_id),
        reason=payload.reason,
        revision=payload.revision,
    )


# ---------------------------------------------------------------------------
# Workspace MFA policy
# ---------------------------------------------------------------------------


@workspace_mfa_router.patch("/{workspace_id}/settings/mfa")
def set_workspace_mfa_requirement(
    workspace_id: UUID, payload: WorkspaceMfaInput, user: CurrentUser
) -> dict:
    return two_step.set_workspace_requirement(user, str(workspace_id), payload.required)


# ---------------------------------------------------------------------------
# Platform owner 24-hour assisted recovery endpoints
# ---------------------------------------------------------------------------


@platform_recovery_router.post("/lookup")
async def lookup_recovery_target(
    payload: RecoveryLookupInput, request: Request, owner: PlatformOwner
) -> dict:
    administration.limit_write(owner)
    if not await password_matches(owner, payload.current_password.get_secret_value(), request):
        raise CodedError(400, "current_password_incorrect", "Current password is incorrect.")
    return await run_in_threadpool(
        two_step.lookup_recovery_target,
        owner,
        str(payload.email),
        payload.totp_code,
    )


@platform_recovery_router.get("")
def list_recovery_requests(
    owner: PlatformOwner,
    state: Annotated[
        Literal["scheduled", "cancelled", "applying", "completed"] | None, Query()
    ] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> dict:
    return two_step.list_recovery_requests(owner, state=state, limit=limit)


@platform_recovery_router.get("/{request_id}")
def get_recovery_request(request_id: UUID, owner: PlatformOwner) -> dict:
    return two_step.get_recovery_request(owner, str(request_id))


@platform_recovery_router.post("", status_code=202)
def initiate_recovery_request(
    payload: CreateRecoveryInput, owner: PlatformOwner, response: Response
) -> dict:
    del response
    administration.limit_write(owner)
    return two_step.initiate_recovery(
        owner,
        target_user_id=str(payload.target_user_id),
        confirmation_token=payload.confirmation_token,
        verification_method=payload.verification_method,
        reason=payload.reason,
    )


@platform_recovery_router.post("/{request_id}/cancel", status_code=204)
def owner_cancel_recovery(
    request_id: UUID, payload: OwnerCancelRecoveryInput, owner: PlatformOwner
) -> None:
    administration.limit_write(owner)
    two_step.cancel_by_owner(
        owner,
        request_id=str(request_id),
        reason=payload.reason,
        revision=payload.revision,
    )


@platform_recovery_router.post("/{request_id}/complete")
def complete_recovery_request(request_id: UUID, owner: PlatformOwner) -> dict:
    administration.limit_write(owner)
    return two_step.complete_recovery(str(request_id))
