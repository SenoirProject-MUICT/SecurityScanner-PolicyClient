"""Server-side maintenance mode enforcement middleware."""

from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from policydesk_api.core.config import get_settings
from policydesk_api.services import maintenance


def _is_allowlisted(method: str, path: str) -> bool:
    if method == "OPTIONS":
        return True
    prefix = get_settings().api_prefix.rstrip("/")
    if not path.startswith(prefix):
        return True
    rel = path[len(prefix) :] or "/"
    if rel in {"/health", "/health/ready"}:
        return True
    # Read by the sign-in, setup, and maintenance pages, which stay usable during maintenance.
    if method == "GET" and rel in {"/maintenance", "/auth/capabilities", "/features/public"}:
        return True
    if rel in {"/auth/sign-in", "/auth/sign-out", "/auth/refresh"}:
        return True
    if rel == "/platform/me" or rel.startswith("/platform/"):
        return True
    if rel == "/setup" or rel.startswith("/setup/"):
        return True
    if rel == "/updates/progress":
        return True
    # Product owner decision (2026-12-18): GitHub webhooks keep processing during maintenance.
    if method == "POST" and rel == "/integrations/github/webhook":
        return True
    # Allow the GitHub App manifest callback so the platform owner can connect/replace the App.
    if method == "GET" and rel == "/integrations/github/app/callback":
        return True
    return False


class MaintenanceMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if _is_allowlisted(request.method, request.url.path):
            return await call_next(request)
        state = await run_in_threadpool(maintenance.current_state)
        if not state.enabled:
            return await call_next(request)
        owner_id = await run_in_threadpool(maintenance.cached_owner_id)
        if owner_id is not None:
            user_id = await run_in_threadpool(maintenance.resolve_request_user_id, request)
            if user_id == owner_id:
                return await call_next(request)
        return JSONResponse(
            status_code=503,
            content={"detail": maintenance.maintenance_detail(state)},
            headers={"Retry-After": maintenance.RETRY_AFTER_SECONDS},
        )
