"""The routes that change a picture: who may send, how often, how much and for how long.

Before any of the body is read: the declared length, the sign-in, the person's limit of picture
changes, and that no other change of theirs is still running. The body must then arrive within
RECEIVE_SECONDS and stay under MAX_UPLOAD_REQUEST_BYTES. Only the picture routes use this:
GitHub webhooks are larger.
"""

import asyncio

from fastapi import HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.routing import APIRoute

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import get_picture_change_limiter

# A 10 MB file plus the multipart wrapping around it.
MAX_UPLOAD_REQUEST_BYTES = 11 * 1024 * 1024
# How long the whole body may take to arrive: a 10 MB picture needs about 1.4 Mbit/s.
RECEIVE_SECONDS = 60

# People with a picture change running. Per process, like the one-conversion-at-a-time turn.
_changing: set[str] = set()


class PictureRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def limited(request: Request):
            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_UPLOAD_REQUEST_BYTES:
                raise _too_large()
            user = await run_in_threadpool(
                get_current_user, request, request.headers.get("authorization")
            )
            _reserve(user.id)
            try:
                return await handle(Request(request.scope, _bounded(request.receive)))
            finally:
                _changing.discard(user.id)

        return limited


def _reserve(user_id: str) -> None:
    """Count this change and take the person's one place. Nothing awaits in here, so two
    requests cannot both pass."""
    limiter = get_picture_change_limiter()
    wait = limiter.retry_after(user_id, get_settings().picture_change_limit)
    if wait is not None:
        raise _wait("Too many picture changes. Try again in a few minutes.", wait)
    if user_id in _changing:
        raise _wait("Another picture of yours is still being saved. Try again in a moment.", 5)
    limiter.record(user_id)
    _changing.add(user_id)


def _bounded(receive):
    """`receive` for one request body, limited in size and in the time it may take to arrive."""
    deadline = asyncio.get_running_loop().time() + RECEIVE_SECONDS
    received = 0
    complete = False

    async def bounded():
        nonlocal received, complete
        if complete:  # From here on it only waits for the client to leave.
            return await receive()
        try:
            async with asyncio.timeout_at(deadline):
                message = await receive()
        except TimeoutError:
            raise _too_slow() from None
        received += len(message.get("body", b""))
        if received > MAX_UPLOAD_REQUEST_BYTES:
            raise _too_large()
        complete = not message.get("more_body", False)
        return message

    return bounded


def _wait(detail: str, seconds: int) -> HTTPException:
    return HTTPException(status_code=429, detail=detail, headers={"Retry-After": str(seconds)})


def _too_large() -> HTTPException:
    # Closing the connection is what keeps the server from reading the rest of the body.
    return HTTPException(
        status_code=413,
        detail="Pictures must be 10 MB or smaller.",
        headers={"Connection": "close"},
    )


def _too_slow() -> HTTPException:
    return HTTPException(
        status_code=408,
        detail="The picture took too long to arrive. Check your connection and try again.",
        headers={"Connection": "close"},
    )
