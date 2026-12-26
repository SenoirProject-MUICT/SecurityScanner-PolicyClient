import logging
from collections.abc import Sequence
from typing import Any
from uuid import uuid4

from fastapi import FastAPI
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.requests import Request
from fastapi.responses import JSONResponse
from postgrest.exceptions import APIError

from policydesk_api.api.api_key_auth import release_unused_quota
from policydesk_api.api.v1.router import api_router
from policydesk_api.core.audit_actor import actor_scope
from policydesk_api.core.config import get_settings
from policydesk_api.core.maintenance_middleware import MaintenanceMiddleware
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

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Application API for Zentra workflows.",
)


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


def _sanitize_validation_value(value: object) -> object:
    """Replace lone UTF-16 surrogates so JSONResponse can encode validation details as UTF-8."""
    if isinstance(value, str):
        return value.encode("utf-8", errors="replace").decode("utf-8")
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, list):
        return [_sanitize_validation_value(item) for item in value]
    if isinstance(value, tuple):
        return [_sanitize_validation_value(item) for item in value]
    if isinstance(value, dict):
        return {
            _sanitize_validation_value(key): _sanitize_validation_value(item)
            for key, item in value.items()
        }
    return value


def _format_validation_errors(errors: Sequence[Any]) -> list[dict[str, Any]]:
    encoded = jsonable_encoder(
        errors,
        custom_encoder={bytes: lambda value: value.decode("utf-8", errors="replace")},
    )
    sanitized = _sanitize_validation_value(encoded)
    if not isinstance(sanitized, list):
        return []
    for item in sanitized:
        if isinstance(item, dict) and item.get("type") == "string_unicode":
            item["msg"] = "Input contains an unsupported character."
    return sanitized


@app.exception_handler(RequestValidationError)
async def handle_validation_error(request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={"detail": _format_validation_errors(exc.errors())},
    )


# Responses of 1 KiB or more are gzip-compressed for clients that ask (the scanner's fetch-all can
# be large). It is added first, so it is the innermost layer: the two middlewares below are
# BaseHTTPMiddleware, which hands the body on as a stream, and Starlette's gzip only applies its
# minimum size to a body it sees whole. CORS stays outermost, and a 304 has no body to compress.
app.add_middleware(GZipMiddleware, minimum_size=1024)

app.add_middleware(MaintenanceMiddleware)


@app.middleware("http")
async def log_request_errors(request: Request, call_next):
    request_id = uuid4().hex
    request.state.request_id = request_id
    try:
        # Whatever this request writes, background tasks included, is recorded as its caller's.
        with actor_scope(request_id):
            response = await call_next(request)
    except Exception:
        logger.exception(
            "Unhandled request error request_id=%s method=%s path=%s",
            request_id,
            request.method,
            request.url.path,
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
    expose_headers=["Retry-After", "Link", "X-Log-Truncated", "ETag"],
)

app.include_router(api_router, prefix=settings.api_prefix)
