"""A small in-memory sliding-window limiter for sign-in and password changes.

The API runs as one process (`pnpm start` starts a single uvicorn), so process memory is the
right store: no database table, no extra dependency. Deployed with several workers or behind a
load balancer, each process keeps its own counters and the effective limit is the sum over the
processes; see the "Sign-in rate limiting" section in docs/operating.md and apps/backend/README.md.
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from collections.abc import Callable, Generator
from contextlib import contextmanager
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

    def set_window(self, seconds: float) -> None:
        self._window = seconds

    def retry_after(self, key: str, limit: int) -> int | None:
        """Seconds until the key may try again, or None while it is not limited."""
        attempts = self._live(key)
        if attempts is None or len(attempts) < limit:
            return None
        return max(1, math.ceil(attempts[0] + self._window - self._clock()))

    def record(self, key: str) -> float | None:
        """Count one attempt and return its stamp for `release`; None when the key cap is
        exhausted, which fails open. Callers reserve the attempt *before* awaiting the
        upstream call: nothing awaits between `retry_after` and `record`, so concurrent
        requests cannot all pass the check and then record their failures afterwards."""
        now = self._clock()
        attempts = self._live(key, now)
        if attempts is None:
            if len(self._attempts) >= self._max_tracked:
                self._sweep(now)
            if len(self._attempts) >= self._max_tracked:
                return None
            attempts = self._attempts[key] = deque()
        attempts.append(now)
        return now

    def release(self, key: str, stamp: float | None) -> None:
        """Give back a reserved attempt that turned out not to be a credential failure."""
        attempts = self._attempts.get(key)
        if stamp is None or attempts is None:
            return
        try:
            attempts.remove(stamp)
        except ValueError:
            return
        if not attempts:
            del self._attempts[key]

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


_reserve_lock = threading.Lock()


def reserve(limiter: RateLimiter, key: str, limit: int, detail: str) -> None:
    """Count one use, or refuse with 429 and the seconds to wait. Two requests in different threads
    cannot both take the last one."""
    with _reserve_lock:
        wait = limiter.retry_after(key, limit)
        if wait is not None:
            raise HTTPException(status_code=429, detail=detail, headers={"Retry-After": str(wait)})
        limiter.record(key)


@lru_cache
def get_sign_in_limiter() -> RateLimiter:
    settings = get_settings()
    return RateLimiter(settings.rate_limit_window_seconds, settings.rate_limit_max_tracked_keys)


class BoundedRateLimiter(RateLimiter):
    """A limiter that still tracks new failures when it is full.

    The base class sweeps every key when it fills up and then stops tracking, so a flood of
    invented keys makes each new failure rescan all of them and leaves later failures uncounted.
    Here a full limiter evicts its oldest key instead: constant work, and the key being limited
    right now is always tracked.
    """

    def record(self, key: str) -> float | None:
        now = self._clock()
        attempts = self._live(key, now)
        if attempts is None:
            if len(self._attempts) >= self._max_tracked:
                del self._attempts[next(iter(self._attempts))]
            attempts = self._attempts[key] = deque()
        attempts.append(now)
        return now


@lru_cache
def get_api_key_limiter() -> BoundedRateLimiter:
    settings = get_settings()
    return BoundedRateLimiter(
        settings.rate_limit_window_seconds, settings.rate_limit_max_tracked_keys
    )


API_KEY_USAGE_WINDOW_SECONDS = 60


@lru_cache
def get_api_key_usage_limiter() -> BoundedRateLimiter:
    """Successful requests per API key per minute (see `api_key_auth.require_api_key`)."""
    return BoundedRateLimiter(
        API_KEY_USAGE_WINDOW_SECONDS, get_settings().rate_limit_max_tracked_keys
    )


@lru_cache
def get_training_download_limiter() -> BoundedRateLimiter:
    """Training data downloads per person and workspace (see `services.training_data`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.training_download_window_seconds, settings.rate_limit_max_tracked_keys
    )


@lru_cache
def get_audit_export_limiter() -> BoundedRateLimiter:
    """Audit log downloads per person and workspace (see `services.audit_log`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.audit_export_window_seconds, settings.rate_limit_max_tracked_keys
    )


@lru_cache
def get_policy_export_limiter() -> BoundedRateLimiter:
    """Policy exports per person and workspace (see `services.policy_export`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.policy_export_window_seconds, settings.rate_limit_max_tracked_keys
    )


@lru_cache
def get_audit_count_limiter() -> BoundedRateLimiter:
    """Audit log counts per person and workspace (see `services.audit_log`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.audit_count_window_seconds, settings.rate_limit_max_tracked_keys
    )


@lru_cache
def get_search_limiter() -> BoundedRateLimiter:
    """Workspace searches per person and workspace (see `services.search`)."""
    settings = get_settings()
    return BoundedRateLimiter(settings.search_window_seconds, settings.rate_limit_max_tracked_keys)


SCAN_AGAIN_WINDOW_SECONDS = 3600


@lru_cache
def get_scan_again_limiter() -> BoundedRateLimiter:
    """Scans asked for again per workspace and hour: each one costs money (`services.scan_rerun`)."""
    return BoundedRateLimiter(SCAN_AGAIN_WINDOW_SECONDS, get_settings().rate_limit_max_tracked_keys)


ANNOUNCEMENT_WRITE_WINDOW_SECONDS = 3600


@lru_cache
def get_announcement_write_limiter() -> BoundedRateLimiter:
    """Announcement writes per scope (workspace or platform) and hour."""
    return BoundedRateLimiter(
        ANNOUNCEMENT_WRITE_WINDOW_SECONDS, get_settings().rate_limit_max_tracked_keys
    )


CHANNEL_TEST_WINDOW_SECONDS = 600


@lru_cache
def get_channel_test_limiter() -> BoundedRateLimiter:
    """Slack/Discord webhook test sends (5 per 10 min per bucket, 15 per workspace)."""
    return BoundedRateLimiter(
        CHANNEL_TEST_WINDOW_SECONDS, get_settings().rate_limit_max_tracked_keys
    )


class InFlightLimiter:
    """Bounds how many calls a key may have running at once in this process.

    Entries are removed as soon as the active count returns to zero.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._active: dict[str, int] = {}

    @contextmanager
    def acquire(self, key: str, limit: int, detail: str, retry_after: int = 1) -> Generator[None]:
        with self._lock:
            count = self._active.get(key, 0)
            if count >= limit:
                raise HTTPException(
                    status_code=429,
                    detail=detail,
                    headers={"Retry-After": str(retry_after)},
                )
            self._active[key] = count + 1
        try:
            yield
        finally:
            with self._lock:
                remaining = self._active.get(key, 1) - 1
                if remaining <= 0:
                    self._active.pop(key, None)
                else:
                    self._active[key] = remaining

    def clear(self) -> None:
        with self._lock:
            self._active.clear()


@lru_cache
def get_search_concurrency_limiter() -> InFlightLimiter:
    """Simultaneous searches running per person (see `services.search`)."""
    return InFlightLimiter()


@lru_cache
def get_scan_again_in_flight() -> InFlightLimiter:
    """ "Scan again" presses going at once per person (see `services.scan_rerun`)."""
    return InFlightLimiter()


@lru_cache
def get_overview_limiter() -> BoundedRateLimiter:
    """Overview reads per person and workspace (see `services.overview`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.overview_rate_window_seconds, settings.rate_limit_max_tracked_keys
    )


@lru_cache
def get_profile_change_limiter() -> BoundedRateLimiter:
    """Changes to one's own profile per person (see `PATCH /auth/me`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.profile_change_window_seconds, settings.rate_limit_max_tracked_keys
    )


@lru_cache
def get_picture_change_limiter() -> BoundedRateLimiter:
    """Picture uploads and removals per person (see `api.picture_route`)."""
    settings = get_settings()
    return BoundedRateLimiter(
        settings.picture_change_window_seconds, settings.rate_limit_max_tracked_keys
    )


def too_many_attempts(wait_seconds: int) -> HTTPException:
    """The only answer a limited client gets: 429, nothing about any account, and a wait."""
    return HTTPException(
        status_code=429,
        detail=SIGN_IN_LIMIT_MESSAGE,
        headers={"Retry-After": str(wait_seconds)},
    )
