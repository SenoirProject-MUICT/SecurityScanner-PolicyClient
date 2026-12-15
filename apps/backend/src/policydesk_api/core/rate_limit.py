"""A small in-memory sliding-window limiter for sign-in and password changes.

The API runs as one process (`pnpm start` starts a single uvicorn), so process memory is the
right store: no database table, no extra dependency. Deployed with several workers or behind a
load balancer, each process keeps its own counters and the effective limit is the sum over the
processes; see the "Sign-in rate limiting" section in the README files.
"""

from __future__ import annotations

import math
import time
from collections import deque
from collections.abc import Callable
from functools import lru_cache

from fastapi import HTTPException

from policydesk_api.core.config import get_settings

SIGN_IN_LIMIT_MESSAGE = "Too many sign-in attempts. Try again in a few minutes."


class RateLimiter:
    """Sliding-window failure counters, in memory.

    Memory is bounded: timestamps are pruned on every touch, and the number of tracked keys is
    capped — expired keys are swept first, and past the cap a new key is simply not tracked, so
    a flood of invented emails can neither grow the store nor block anyone else.
    """

    def __init__(
        self,
        window_seconds: float,
        max_tracked_keys: int,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._window = window_seconds
        self._max_tracked = max_tracked_keys
        self._clock = clock
        self._attempts: dict[str, deque[float]] = {}

    def retry_after(self, key: str, limit: int) -> int | None:
        """Seconds until the key may try again, or None while it is not limited."""
        attempts = self._live(key)
        if attempts is None or len(attempts) < limit:
            return None
        return max(1, math.ceil(attempts[0] + self._window - self._clock()))

    def record(self, key: str) -> None:
        """Count one failure. Fails open when the key cap is exhausted."""
        now = self._clock()
        attempts = self._live(key, now)
        if attempts is None:
            if len(self._attempts) >= self._max_tracked:
                self._sweep(now)
            if len(self._attempts) >= self._max_tracked:
                return
            attempts = self._attempts[key] = deque()
        attempts.append(now)

    def clear(self, key: str) -> None:
        """Forget every failure recorded for the key, as a successful sign-in does."""
        self._attempts.pop(key, None)

    def _live(self, key: str, now: float | None = None) -> deque[float] | None:
        """The key's unexpired timestamps, pruned in place; None when there are none."""
        attempts = self._attempts.get(key)
        if attempts is None:
            return None
        now = self._clock() if now is None else now
        cutoff = now - self._window
        while attempts and attempts[0] <= cutoff:
            attempts.popleft()
        return attempts or None

    def _sweep(self, now: float) -> None:
        for key in [
            key for key, attempts in self._attempts.items() if self._live(key, now) is None
        ]:
            del self._attempts[key]


@lru_cache
def get_sign_in_limiter() -> RateLimiter:
    settings = get_settings()
    return RateLimiter(settings.rate_limit_window_seconds, settings.rate_limit_max_tracked_keys)


def too_many_attempts(wait_seconds: int) -> HTTPException:
    """The only answer a limited client gets: 429, nothing about any account, and a wait."""
    return HTTPException(
        status_code=429,
        detail=SIGN_IN_LIMIT_MESSAGE,
        headers={"Retry-After": str(wait_seconds)},
    )
