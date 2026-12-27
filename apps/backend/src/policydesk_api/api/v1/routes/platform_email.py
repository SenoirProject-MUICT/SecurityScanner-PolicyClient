"""The Platform owner's email service settings. A test email is only queued here; the sender job
delivers it."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import AuthenticatedUser, PlatformOwner
from policydesk_api.api.v1.routes.platform import password_matches
from policydesk_api.schemas.email import (
    ActiveEmailService,
    EmailServiceChange,
    NewEmailService,
    TestEmailRequest,
)
from policydesk_api.services import administration, email_services
from policydesk_api.services.email_services import EmailError

CODES = {
    401: "sign_in_required",
    403: "forbidden",
    429: "rate_limited",
    503: "temporarily_unavailable",
}


class EmailRoute(APIRoute):
    """Errors carry a stable code, a refused body is never repeated, and nothing is cached."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def answer(request: Request):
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
                response = _error(422, "validation_error", "Check the highlighted fields.", fields)
            except HTTPException as error:
                # Ours carry a code; the sign-in, owner and rate limit checks get one here.
                code = getattr(error, "code", None) or CODES.get(error.status_code)
                if code is None:
                    raise
                response = _error(error.status_code, code, error.detail)
                response.headers.update(error.headers or {})
            response.headers["Cache-Control"] = "no-store"
            return response

        return answer


def _error(status: int, code: str, detail: str, fields: list | None = None) -> JSONResponse:
    content = {"detail": detail, "code": code} | ({"fields": fields} if fields else {})
    return JSONResponse(content, status_code=status)


router = APIRouter(prefix="/platform/email", tags=["platform email"], route_class=EmailRoute)


async def _confirm_password(user: AuthenticatedUser, password: str, request: Request) -> None:
    administration.limit_write(user)
    if not await password_matches(user, password, request):
        raise EmailError(400, "current_password_incorrect", "Current password is incorrect.")


@router.get("")
def get_email_settings(user: PlatformOwner) -> dict:
    return email_services.overview()


@router.post("/services", status_code=201)
async def add_email_service(
    payload: NewEmailService, request: Request, user: PlatformOwner
) -> dict:
    email_services.require_https()
    await _confirm_password(user, payload.current_password.get_secret_value(), request)
    return await run_in_threadpool(email_services.create, user, payload)


@router.patch("/services/{service_id}")
async def change_email_service(
    service_id: UUID, payload: EmailServiceChange, request: Request, user: PlatformOwner
) -> dict:
    email_services.require_https()
    await _confirm_password(user, payload.current_password.get_secret_value(), request)
    return await run_in_threadpool(email_services.update, user, str(service_id), payload)


@router.delete("/services/{service_id}", status_code=204)
def delete_email_service(service_id: UUID, user: PlatformOwner) -> Response:
    administration.limit_write(user)
    email_services.delete(user, str(service_id))
    return Response(status_code=204)


@router.post("/services/{service_id}/tests", status_code=202)
async def send_test_email(
    service_id: UUID,
    payload: TestEmailRequest,
    request: Request,
    user: PlatformOwner,
    idempotency_key: Annotated[UUID, Header()],
) -> dict:
    email_services.require_https()
    await _confirm_password(user, payload.current_password.get_secret_value(), request)
    return await run_in_threadpool(
        email_services.start_test, user, str(service_id), payload, str(idempotency_key)
    )


@router.get("/tests/{test_id}")
def get_test_email(test_id: UUID, user: PlatformOwner) -> dict:
    return email_services.get_test(str(test_id))


@router.put("/active")
def set_active_email_service(payload: ActiveEmailService, user: PlatformOwner) -> dict:
    administration.limit_write(user)
    return email_services.set_active(
        user,
        str(payload.service_id) if payload.service_id else None,
        str(payload.test_id) if payload.test_id else None,
        payload.generation,
    )
