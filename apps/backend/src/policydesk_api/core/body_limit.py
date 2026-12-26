"""How large a request body may be, on every route.

A declared length over the limit is refused before anything is read; a body without one stops being
read at the limit. Nothing is buffered here: each chunk goes on to the application as it arrives.
It is the innermost middleware of the app, so a refusal still gets CORS headers, a request ID and a
log line.
"""

import re

from fastapi import HTTPException
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Receive, Scope, Send

from policydesk_api.core.config import get_settings

# The largest body the other routes' validation allows is under 1 MB (a 65,000 character merge
# message with every character escaped).
MAX_BODY_BYTES = 2 * 1024 * 1024
# GitHub caps a webhook payload at 25 MB.
MAX_WEBHOOK_BODY_BYTES = 25 * 1024 * 1024
# A 10 MB picture file plus the multipart wrapping around it.
MAX_PICTURE_REQUEST_BYTES = 11 * 1024 * 1024

_TOO_LARGE = "This request is too large."
_PICTURE_TOO_LARGE = "Pictures must be 10 MB or smaller."

# POST routes that take more (or explain it differently): path below the API prefix, limit, message.
OWN_LIMITS = (
    (re.compile(r"/integrations/github/webhook"), MAX_WEBHOOK_BODY_BYTES, _TOO_LARGE),
    (re.compile(r"/me/avatar"), MAX_PICTURE_REQUEST_BYTES, _PICTURE_TOO_LARGE),
    (re.compile(r"/workspaces/[^/]+/banner"), MAX_PICTURE_REQUEST_BYTES, _PICTURE_TOO_LARGE),
)


def _limit_of(scope: Scope) -> tuple[int, str]:
    if scope["method"] == "POST":
        prefix = scope.get("root_path", "") + get_settings().api_prefix.rstrip("/")
        path = scope["path"].removeprefix(prefix)
        for pattern, limit, detail in OWN_LIMITS:
            if pattern.fullmatch(path):
                return limit, detail
    return MAX_BODY_BYTES, _TOO_LARGE


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        limit, detail = _limit_of(scope)
        # Closing the connection is what keeps the server from reading the rest of the body.
        close = {"Connection": "close"}
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            refusal = JSONResponse({"detail": detail}, status_code=413, headers=close)
            await refusal(scope, receive, send)
            return
        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                # Raised to whoever is reading the body; the application answers it like any other.
                raise HTTPException(status_code=413, detail=detail, headers=close)
            return message

        await self.app(scope, limited_receive, send)
