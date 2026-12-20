"""Authentication for the external, read-only API: a workspace API key in the Authorization header.

Use it as ``Annotated[ApiKeyPrincipal, Depends(require_api_key("policies:read"))]`` on a route whose path (or query) carries
``workspace_id``. It is separate from ``get_current_user``: the web client's sign-in flow never
goes through here, and a user session token is not accepted here.

Order of checks, and what each failure answers:

1. no ``Authorization: Bearer`` header, or a value that is not shaped like a key: 401 (no
   lookup, nothing counted)
2. the same key already failed too many times from this address recently: 429, before the
   lookup. Failures are counted per address *and* key, never per address alone, and only a key
   that fails is ever counted, so a valid key is never blocked
3. unknown, revoked or expired key: 401, with one identical message for all three so a caller
   learns nothing about which keys exist
4. the key lacks the scope this route needs: 403
5. the key belongs to a different workspace than the one in the URL: 403

The key is looked up by its SHA-256 and the stored hash is then compared with
``hmac.compare_digest``. ``last_used_at`` is updated after the response is built and at most once
every five minutes per key, so a busy integration costs one write per window, and a failed write
never fails the request. The key and its hash are never logged; log lines carry the key id.
"""

import hmac
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import BackgroundTasks, Header, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from policydesk_api.core import api_keys as keys
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import get_api_key_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import api_keys as repository

logger = logging.getLogger("policydesk.api.api_key_auth")

INVALID_KEY = "Invalid or missing API key."
WRONG_SCOPE = "This API key does not have the scope this endpoint needs."
WRONG_WORKSPACE = "This API key cannot access this workspace."
TOO_MANY_BAD_KEYS = "This API key was rejected too many times. Try again in a few minutes."
LAST_USED_INTERVAL = timedelta(minutes=5)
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


def _record_last_used(key_id: str, now: datetime) -> None:
    try:
        repository.touch_last_used(get_admin_client(), key_id, now.isoformat())
    except Exception:
        logger.warning("Could not record API key use key_id=%s", key_id, exc_info=True)


def require_api_key(scope: str) -> Callable[..., Awaitable[ApiKeyPrincipal]]:
    async def authenticate(
        request: Request,
        background_tasks: BackgroundTasks,
        workspace_id: str,
        authorization: Annotated[str | None, Header()] = None,
    ) -> ApiKeyPrincipal:
        request_id = getattr(request.state, "request_id", "unknown")
        scheme, _, presented = (authorization or "").partition(" ")
        presented = presented.strip()
        # Not a key at all (a session token, junk): refused with no lookup and nothing counted.
        if scheme.lower() != "bearer" or not keys.looks_like_key(presented):
            raise _unauthorized()

        # The limiter is a plain dict with no lock. Every call to it below is made here, on the
        # event loop, never inside the worker thread that does the database lookup, so parallel
        # requests cannot interleave inside it. Failures are counted per address *and* key, so a
        # valid key is never slowed by other keys failing, even from the same address (a proxy,
        # or a revoked key that is still polling after a rotation).
        limiter = get_api_key_limiter()
        bucket = f"{_client_address(request)}|{keys.hash_key(presented)}"
        wait = limiter.retry_after(bucket, get_settings().api_key_failures_per_key)
        if wait is not None:
            logger.warning("API key rejected request_id=%s reason=rate_limited", request_id)
            raise HTTPException(
                status_code=429, detail=TOO_MANY_BAD_KEYS, headers={"Retry-After": str(wait)}
            )

        row = await run_in_threadpool(_find_valid_key, presented)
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
        if row["workspace_id"].lower() != workspace_id.lower():
            logger.warning(
                "API key rejected request_id=%s key_id=%s reason=wrong_workspace",
                request_id,
                row["id"],
            )
            raise HTTPException(status_code=403, detail=WRONG_WORKSPACE)

        # Only a request that passed every check counts as a use, so a key probing other
        # workspaces or scopes leaves no trace in last_used_at.
        now = datetime.now(UTC)
        last_used = _parse_time(row["last_used_at"])
        if last_used is None or now - last_used >= LAST_USED_INTERVAL:
            background_tasks.add_task(_record_last_used, row["id"], now)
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
