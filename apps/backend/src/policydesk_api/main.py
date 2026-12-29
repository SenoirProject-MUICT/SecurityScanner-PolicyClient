import logging
from uuid import uuid4

from fastapi import FastAPI
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.requests import Request
from fastapi.responses import JSONResponse
from postgrest.exceptions import APIError
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from policydesk_api.api.api_key_auth import release_unused_quota
from policydesk_api.api.v1.router import api_router
from policydesk_api.core.audit_actor import actor_scope
from policydesk_api.core.body_limit import BodyLimitMiddleware
from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.core.maintenance_middleware import MaintenanceMiddleware
from policydesk_api.core.update_pause import UpdatePauseMiddleware
from policydesk_api.services.account_deletion import OwnerTransferRequiredError
from policydesk_api.services.device_sessions import SessionError
from policydesk_api.services.workspace_members import AlreadyMemberError

settings = get_settings()
logger = logging.getLogger("policydesk.api")

_POSTGREST_ERROR_MAP: dict[str, tuple[int, str]] = {
    "22P02": (400, "Invalid identifier or parameter format."),
    "22P05": (422, "Input contains an unsupported character."),
    "22007": (422, "Enter a valid date in YYYY-MM-DD format."),
    "22008": (422, "Enter a valid date in YYYY-MM-DD format."),
    "23514": (422, "Input violates a data constraint."),
    "23505": (409, "This record already exists."),
    "42501": (403, "You do not have permission to perform this action."),
    "PGRST116": (404, "The requested resource could not be found."),
}

# A server does not publish its API documentation pages.
_on_server = settings.install_kind == "server"

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Application API for Zentra workflows.",
    docs_url=None if _on_server else "/docs",
    redoc_url=None if _on_server else "/redoc",
    openapi_url=None if _on_server else "/openapi.json",
)


@app.exception_handler(SessionError)
async def handle_session_error(request: Request, exc: SessionError):
    return JSONResponse(
        status_code=exc.status_code, content={"detail": exc.detail, "code": exc.code}
    )


@app.exception_handler(RequestValidationError)
async def handle_validation_error(request: Request, exc: RequestValidationError):
    path = request.url.path.removeprefix(settings.api_prefix)
    if (
        "/email-invites" in path
        or path.startswith(("/auth/me/sessions", "/auth/me/email-confirmation"))
        or path in ("/auth/sign-in", "/auth/refresh")
    ):
        return JSONResponse(
            status_code=422, content={"detail": "Invalid request.", "code": "validation_error"}
        )
    if path.startswith("/auth/"):
        # These requests carry passwords: name the field and the problem, never what was sent.
        exc = RequestValidationError(
            [{key: item[key] for key in ("type", "loc", "msg")} for item in exc.errors()]
        )
    return await request_validation_exception_handler(request, exc)


@app.exception_handler(APIError)
async def handle_postgrest_error(request: Request, exc: APIError):
    mapped = _POSTGREST_ERROR_MAP.get(exc.code or "")
    if mapped is None:
        raise exc
    status_code, detail = mapped
    return JSONResponse(status_code=status_code, content={"detail": detail})


@app.exception_handler(AlreadyMemberError)
async def handle_already_member(request: Request, exc: AlreadyMemberError):
    return JSONResponse(
        status_code=409, content={"detail": exc.detail, "workspaceId": exc.workspace_id}
    )


@app.exception_handler(OwnerTransferRequiredError)
async def handle_owner_transfer_required(request: Request, exc: OwnerTransferRequiredError):
    return exc.to_response()


@app.exception_handler(CodedError)
async def handle_coded_error(request: Request, exc: CodedError):
    link = {"url": exc.url} if exc.url else {}
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": exc.code, **link},
        headers=exc.headers,
    )


# Every request body has a size limit. It is added first, so it is the innermost layer and the
# layers around it give its 413 the same headers and logging as any other answer.
app.add_middleware(BodyLimitMiddleware)

# Responses of 1 KiB or more are gzip-compressed for clients that ask (the scanner's fetch-all can
# be large). It is inside the two middlewares below, which are
# BaseHTTPMiddleware, which hands the body on as a stream, and Starlette's gzip only applies its
# minimum size to a body it sees whole. CORS stays outermost, and a 304 has no body to compress.
app.add_middleware(GZipMiddleware, minimum_size=1024)

app.add_middleware(MaintenanceMiddleware)
# Outside maintenance: during an update the owner, sign-in and GitHub's webhook are refused too.
app.add_middleware(UpdatePauseMiddleware)


@app.middleware("http")
async def log_request_errors(request: Request, call_next):
    request_id = uuid4().hex
    request.state.request_id = request_id
    try:
        # Whatever this request writes, background tasks included, is recorded as its caller's.
        with actor_scope(request_id):
            response = await call_next(request)
    except Exception as error:
        # Only the code/type: exception messages can quote request values or database rows.
        logger.error(
            "Unhandled request error request_id=%s method=%s path=%s error_type=%s",
            request_id,
            request.method,
            request.url.path,
            getattr(error, "code", None) or type(error).__name__,
        )
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error.", "request_id": request_id},
            headers={"X-Request-ID": request_id},
        )

    release_unused_quota(request, response.status_code)

    if response.status_code >= 500:
        logger.error(
            "Request failed request_id=%s status=%s method=%s path=%s",
            request_id,
            response.status_code,
            request.method,
            request.url.path,
        )
    elif response.status_code >= 400:
        logger.warning(
            "Request rejected request_id=%s status=%s method=%s path=%s",
            request_id,
            response.status_code,
            request.method,
            request.url.path,
        )

    if "/email-invites" in request.url.path or request.url.path.startswith(
        f"{settings.api_prefix}/auth/"
    ):
        response.headers["Cache-Control"] = "no-store"
    response.headers["X-Request-ID"] = request_id
    return response


# Register CORS after log_request_errors so CORS is outermost and applies to 500 responses too.
# Expose the retry delay, job log metadata and the policy ETag to cross-origin clients.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "Retry-After",
        "Link",
        "X-Log-Truncated",
        "ETag",
        # The policy export's file name and counts.
        "Content-Disposition",
        "X-Policy-Count",
        "X-Policies-Missing",
    ],
)

app.include_router(api_router, prefix=settings.api_prefix)

# Added last, so outermost: everything inside sees the visitor's address and scheme as the web
# server reports them. From any other peer these headers are ignored.
if settings.trusted_web_server:
    app.add_middleware(ProxyHeadersMiddleware, trusted_hosts=[settings.trusted_web_server])
