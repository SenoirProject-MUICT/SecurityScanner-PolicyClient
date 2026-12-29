"""The pause while the update helper backs up, migrates and replaces a server install.

Nobody may write during that time, so only health and update progress answer. The helper asks for
the pause in the status.json it shares with the API: `"paused": true`, written again at least every
MAX_SILENCE_SECONDS. The API keeps nothing of its own, so a restarted API is still paused, and a
helper that died cannot lock everyone out. The database is never asked: it may be down.
"""

import json
import time
from pathlib import Path

from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request

from policydesk_api.core.config import get_settings

MAX_SILENCE_SECONDS = 15 * 60
RETRY_AFTER_SECONDS = "30"
MESSAGE = "Zentra is updating. It will be back in a few minutes."
UNAVAILABLE_MESSAGE = "Zentra isn’t available right now."
ALLOWED = {"/health", "/health/ready", "/updates/progress"}


def pause_detail() -> dict[str, str] | None:
    settings = get_settings()
    # A copy started by `pnpm start` is stopped while it updates and needs no pause.
    if settings.install_kind != "server" or not settings.update_dir:
        return None
    path = Path(settings.update_dir) / "status.json"
    try:
        silence = time.time() - path.stat().st_mtime
        status = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return None
    # abs: a file dated far ahead, after the clock jumped back, must not stretch the pause.
    if not (
        isinstance(status, dict)
        and status.get("paused") is True
        and abs(silence) < MAX_SILENCE_SECONDS
    ):
        return None
    state = status.get("state")
    if state == "rollback-failed" or (state == "failed" and status.get("rolledBack") is not True):
        return {"reason": "updating", "state": "rollback-failed", "message": UNAVAILABLE_MESSAGE}
    return {"reason": "updating", "message": MESSAGE}


def active() -> bool:
    return pause_detail() is not None


class UpdatePauseMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        prefix = get_settings().api_prefix.rstrip("/")
        path = request.url.path
        if path.startswith(prefix) and path[len(prefix) :] in ALLOWED:
            return await call_next(request)
        detail = await run_in_threadpool(pause_detail)
        if detail is None:
            return await call_next(request)
        return JSONResponse(
            status_code=503,
            content={"detail": detail},
            headers={"Retry-After": RETRY_AFTER_SECONDS},
        )
