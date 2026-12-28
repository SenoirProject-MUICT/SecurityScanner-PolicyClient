"""Authentication for the external, read-only API: a workspace API key in the Authorization header.

Use it as ``Annotated[ApiKeyPrincipal, Depends(require_api_key("policies:read"))]``. The workspace
being addressed is the route's ``workspace_id`` path parameter, when the route has one; a route
without one (the scanner's short address ``GET /scanner/policies``) reads only the key's own
workspace, because a key already belongs to one workspace. A workspace value supplied anywhere
else (query, header, body, cookie) is never consulted. It is separate from ``get_current_user``:
the web client's sign-in flow never goes through here, and a user session token is not accepted
here.

Order of checks, and what each failure answers:

0. a key sent over plain HTTP from another machine: 400 (keys are bearer secrets; see
   ``api_key_require_tls``). Nothing is looked up.
1. no ``Authorization: Bearer`` header, or a value that is not shaped like a key: 401 (no
   lookup, nothing counted)
2. the same key already failed too many times from this address recently: 429, before the
   lookup. Failures are counted per address *and* key, never per address alone, and only a key
   that fails is ever counted, so a valid key is never blocked
3. unknown, revoked or expired key: 401, with one identical message for all three so a caller
   learns nothing about which keys exist
4. the key lacks the scope this route needs: 403
5. the key belongs to a different workspace than the one in the URL: 403
6. the route has a per-key request limit (``limit_setting``) and the key used it up: 429 with
   ``Retry-After``. Only a request that passed 1-5 counts, so probing never spends a quota

The key is looked up by its SHA-256 and the stored hash is then compared with
``hmac.compare_digest``. ``last_used_at`` is updated after the response is built and at most once
every five minutes per key, so a busy integration costs one write per window, and a failed write
never fails the request. The key and its hash are never logged; log lines carry the key id.
The digest is sent to the database in a POST body (an RPC), never in a URL.

Concurrency: concurrent requests with the same key share one database lookup, and at most
``api_key_max_concurrent_lookups`` lookups run at once; the rest get 429 immediately.
"""

import asyncio
import hmac
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import BackgroundTasks, Header, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from policydesk_api.core import api_keys as keys
from policydesk_api.core.audit_actor import actor_scope, record_api_key
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import get_api_key_limiter, get_api_key_usage_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import api_keys as repository

logger = logging.getLogger("policydesk.api.api_key_auth")

INVALID_KEY = "Invalid or missing API key."
WRONG_SCOPE = "This API key does not have the scope this endpoint needs."
WRONG_WORKSPACE = "This API key cannot access this workspace."
TOO_MANY_BAD_KEYS = "This API key was rejected too many times. Try again in a few minutes."
NEEDS_TLS = "API keys must be sent over HTTPS."
BUSY = "The API is busy. Try again in a moment."
TOO_MANY_REQUESTS = "This API key is making too many requests. Try again shortly."
LAST_USED_INTERVAL = timedelta(minutes=5)
_LOOPBACK = frozenset({"127.0.0.1", "::1"})
_CHALLENGE = {"WWW-Authenticate": "Bearer"}


@dataclass(frozen=True)
class ApiKeyPrincipal:
    key_id: str
    workspace_id: str
    name: str
    scopes: tuple[str, ...]


def _unauthorized() -> HTTPException:
    return HTTPException(status_code=401, detail=INVALID_KEY, headers=_CHALLENGE)


def _parse_time(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


def _client_address(request: Request) -> str:
    """The socket peer, not a client-supplied header (see auth.py)."""
    return request.client.host if request.client else "unknown"


@actor_scope(kind="system")  # Bookkeeping after a read, not something the caller did.
def _record_last_used(key_id: str) -> None:
    try:
        repository.touch_last_used(get_admin_client(), key_id)
    except Exception as error:
        logger.warning(
            "Could not record API key use key_id=%s error_type=%s",
            key_id,
            getattr(error, "code", None) or type(error).__name__,
        )


def _transport_is_acceptable(request: Request) -> bool:
    """Keys are replayable bearer secrets, so plain HTTP is refused unless the other end is this
    computer (for example a TLS-terminating proxy beside the API) or the operator opted out."""
    if request.url.scheme == "https" or not get_settings().api_key_require_tls:
        return True
    return _client_address(request) in _LOOPBACK


class _Lookups:
    """Lookups in flight, shared by everything on the event loop (no locks needed: it is only
    ever touched from there)."""

    active = 0
    shared: dict[str, asyncio.Future] = {}


_ABANDONED = object()


async def _lookup(presented: str, key_hash: str) -> dict | None:
    """One database lookup per key at a time. Requests that arrive while it runs wait for its
    answer instead of starting their own, and the number of lookups at once is capped."""
    running = _Lookups.shared.get(key_hash)
    if running is not None:
        outcome = await asyncio.shield(running)
    else:
        if _Lookups.active >= get_settings().api_key_max_concurrent_lookups:
            raise HTTPException(status_code=429, detail=BUSY, headers={"Retry-After": "1"})
        future: asyncio.Future = asyncio.get_running_loop().create_future()
        _Lookups.shared[key_hash] = future
        _Lookups.active += 1
        outcome = _ABANDONED
        try:
            outcome = await run_in_threadpool(_find_valid_key, presented)
        except Exception as error:
            outcome = error
        finally:
            _Lookups.active -= 1
            _Lookups.shared.pop(key_hash, None)
            future.set_result(outcome)
    if outcome is _ABANDONED:
        raise HTTPException(status_code=503, detail=BUSY, headers={"Retry-After": "1"})
    if isinstance(outcome, Exception):
        raise outcome
    return outcome


def _enforce_request_limit(limit_setting: str, key_id: str, request: Request) -> None:
    """Count one successful request for the key, or refuse it with 429 and a wait.

    Per process and in memory, like the failure limiter: with several workers the limit is
    multiplied. It runs on the event loop with nothing awaited between the check and the count,
    so parallel requests cannot all slip under the limit."""
    request_id = getattr(request.state, "request_id", "unknown")
    limiter = get_api_key_usage_limiter()
    bucket = f"{limit_setting}|{key_id}"
    wait = limiter.retry_after(bucket, getattr(get_settings(), limit_setting))
    if wait is not None:
        logger.warning(
            "API key rate limited request_id=%s key_id=%s limit=%s",
            request_id,
            key_id,
            limit_setting,
        )
        raise HTTPException(
            status_code=429, detail=TOO_MANY_REQUESTS, headers={"Retry-After": str(wait)}
        )
    # Reserved now; `release_unused_quota` gives it back if the route refuses before doing any work.
    request.state.api_key_quota = (bucket, limiter.record(bucket))


# Refusals the route makes before it queries anything: a forbidden status (403) and a bad
# parameter (422). Everything else after authentication, including a 413 (it follows a full read
# and render) and any 5xx, has used the database and stays counted against the key's limit.
_CHEAP_REFUSALS = frozenset({403, 422})


def release_unused_quota(request: Request, status_code: int) -> None:
    """Give back the slot of a request the route refused before doing any work. The limit counts
    requests that did work; a refusal that cost nothing does not use it up. Called once per
    request by the app's request middleware."""
    reserved = getattr(request.state, "api_key_quota", None)
    if reserved is None or status_code not in _CHEAP_REFUSALS:
        return
    request.state.api_key_quota = None
    bucket, stamp = reserved
    get_api_key_usage_limiter().release(bucket, stamp)


def log_key_use(
    request: Request,
    principal: ApiKeyPrincipal,
    route: str,
    status: int,
    policy_count: int,
    response_bytes: int | None = None,
) -> None:
    """One line per successful key request. The key and its hash are never part of it."""
    logger.info(
        "API key request request_id=%s key_id=%s workspace_id=%s route=%s status=%s "
        "policy_count=%s%s",
        getattr(request.state, "request_id", "unknown"),
        principal.key_id,
        principal.workspace_id,
        route,
        status,
        policy_count,
        "" if response_bytes is None else f" response_bytes={response_bytes}",
    )


def require_api_key(
    scope: str, limit_setting: str | None = None
) -> Callable[..., Awaitable[ApiKeyPrincipal]]:
    """``limit_setting`` names a ``Settings`` field holding the key's successful requests per
    minute for this route; without it the route has no per-key request limit."""

    async def authenticate(
        request: Request,
        background_tasks: BackgroundTasks,
        authorization: Annotated[str | None, Header()] = None,
    ) -> ApiKeyPrincipal:
        request_id = getattr(request.state, "request_id", "unknown")
        if not _transport_is_acceptable(request):
            logger.warning("API key rejected request_id=%s reason=plain_http", request_id)
            raise HTTPException(status_code=400, detail=NEEDS_TLS)
        scheme, _, presented = (authorization or "").partition(" ")
        presented = presented.strip()
        # Not a key at all (a session token, junk): refused with no lookup and nothing counted.
        if scheme.lower() != "bearer" or not keys.looks_like_key(presented):
            raise _unauthorized()

        # The limiter is a plain dict with no lock. Every call to it below is made here, on the
        # event loop, never inside the worker thread that does the database lookup, so parallel
        # requests cannot interleave inside it. Requests for one key share a single lookup and
        # each failure is counted, so a burst costs one database call and the next attempt is
        # limited at once. Failures are counted per address *and* key, so a
        # valid key is never slowed by other keys failing, even from the same address (a proxy,
        # or a revoked key that is still polling after a rotation).
        limiter = get_api_key_limiter()
        key_hash = keys.hash_key(presented)
        bucket = f"{_client_address(request)}|{key_hash}"
        wait = limiter.retry_after(bucket, get_settings().api_key_failures_per_key)
        if wait is not None:
            logger.warning("API key rejected request_id=%s reason=rate_limited", request_id)
            raise HTTPException(
                status_code=429, detail=TOO_MANY_BAD_KEYS, headers={"Retry-After": str(wait)}
            )

        row = await _lookup(presented, key_hash)
        if row is None:
            limiter.record(bucket)
            logger.warning("API key rejected request_id=%s reason=invalid_key", request_id)
            raise _unauthorized()

        if scope not in row["scopes"]:
            logger.warning(
                "API key rejected request_id=%s key_id=%s reason=missing_scope",
                request_id,
                row["id"],
            )
            raise HTTPException(status_code=403, detail=WRONG_SCOPE)
        # The workspace being addressed is the route's own `workspace_id` path parameter. Routes
        # without one (the scanner's short address) read only the key's workspace; a workspace
        # supplied in the query string or a header is never read here.
        path_workspace_id = request.path_params.get("workspace_id")
        if (
            path_workspace_id is not None
            and row["workspace_id"].lower() != path_workspace_id.lower()
        ):
            logger.warning(
                "API key rejected request_id=%s key_id=%s reason=wrong_workspace",
                request_id,
                row["id"],
            )
            raise HTTPException(status_code=403, detail=WRONG_WORKSPACE)

        if limit_setting is not None:
            _enforce_request_limit(limit_setting, row["id"], request)

        record_api_key(row["id"])

        # Only a request that passed every check counts as a use, so a key probing other
        # workspaces or scopes leaves no trace in last_used_at.
        now = datetime.now(UTC)
        # Skip scheduling a write for a key used in the last 5 minutes; the database function
        # also refuses to move last_used_at backwards, so a late write cannot undo a newer one.
        last_used = _parse_time(row["last_used_at"])
        if last_used is None or now - last_used >= LAST_USED_INTERVAL:
            background_tasks.add_task(_record_last_used, row["id"])
        return ApiKeyPrincipal(
            key_id=row["id"],
            workspace_id=row["workspace_id"],
            name=row["name"],
            scopes=tuple(row["scopes"]),
        )

    return authenticate


def _find_valid_key(presented: str) -> dict | None:
    """The key's row when it is genuine, active and unexpired; otherwise None. Runs in a worker
    thread: it touches the database and nothing shared."""
    key_hash = keys.hash_key(presented)
    row = repository.get_by_hash(get_admin_client(), key_hash)
    if row is None or not hmac.compare_digest(key_hash, row["key_hash"]):
        return None
    now = datetime.now(UTC)
    expires_at = _parse_time(row["expires_at"])
    # A key without an expiry cannot exist (NOT NULL), and if one ever did it is refused, not
    # trusted forever.
    if row["revoked_at"] is not None or expires_at is None or expires_at <= now:
        return None
    return row
