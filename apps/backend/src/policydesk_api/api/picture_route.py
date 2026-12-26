"""The routes that change a picture: who may send, how often, how much and for how long.

Before any of the body is read: the sign-in, the person's limit of picture changes, and that no
other change of theirs is still running. The body must then arrive within RECEIVE_SECONDS. Its size
is limited for every route by `core.body_limit`.
"""

import asyncio

from fastapi import HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.routing import APIRoute

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import get_picture_change_limiter

# How long the whole body may take to arrive: a 10 MB picture needs about 1.4 Mbit/s.
RECEIVE_SECONDS = 60

# People with a picture change running. Per process, like the one-conversion-at-a-time turn.
_changing: set[str] = set()


class PictureRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def limited(request: Request):
            user = await run_in_threadpool(
                get_current_user, request, request.headers.get("authorization")
            )
            _reserve(user.id)
            try:
                return await handle(Request(request.scope, _timed(request.receive)))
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


def _timed(receive):
    """`receive` for one request body, limited in the time it may take to arrive."""
    deadline = asyncio.get_running_loop().time() + RECEIVE_SECONDS
    complete = False

    async def timed():
        nonlocal complete
        if complete:  # From here on it only waits for the client to leave.
            return await receive()
        try:
            async with asyncio.timeout_at(deadline):
                message = await receive()
        except TimeoutError:
            raise _too_slow() from None
        complete = not message.get("more_body", False)
        return message

    return timed


def _wait(detail: str, seconds: int) -> HTTPException:
    return HTTPException(status_code=429, detail=detail, headers={"Retry-After": str(seconds)})


def _too_slow() -> HTTPException:
    return HTTPException(
        status_code=408,
        detail="The picture took too long to arrive. Check your connection and try again.",
        headers={"Connection": "close"},
    )
