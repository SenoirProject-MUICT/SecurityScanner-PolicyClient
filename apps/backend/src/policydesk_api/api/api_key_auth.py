"""Authentication for the external, read-only API: a workspace API key in the Authorization header.

Use it as ``Annotated[ApiKeyPrincipal, Depends(require_api_key("policies:read"))]`` on a route whose path (or query) carries
``workspace_id``. It is separate from ``get_current_user``: the web client's sign-in flow never
goes through here, and a user session token is not accepted here.

Order of checks, and what each failure answers:

1. no ``Authorization: Bearer`` header, or a value that is not shaped like a key: 401
2. an address that has sent too many bad keys recently: 429 (before any database lookup)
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
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import BackgroundTasks, Header, HTTPException, Request

from policydesk_api.core import api_keys as keys
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import get_api_key_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import api_keys as repository

logger = logging.getLogger("policydesk.api.api_key_auth")

INVALID_KEY = "Invalid or missing API key."
WRONG_SCOPE = "This API key does not have the scope this endpoint needs."
WRONG_WORKSPACE = "This API key cannot access this workspace."
TOO_MANY_BAD_KEYS = "Too many invalid API keys. Try again in a few minutes."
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


def require_api_key(scope: str) -> Callable[..., ApiKeyPrincipal]:
    def authenticate(
        request: Request,
        background_tasks: BackgroundTasks,
        workspace_id: str,
        authorization: Annotated[str | None, Header()] = None,
    ) -> ApiKeyPrincipal:
        request_id = getattr(request.state, "request_id", "unknown")
        scheme, _, presented = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not presented.strip():
            raise _unauthorized()
        presented = presented.strip()

        address = _client_address(request)
        limiter = get_api_key_limiter()
        limit = get_settings().api_key_failures_per_address
        wait = limiter.retry_after(address, limit)
        if wait is not None:
            logger.warning("API key rejected request_id=%s reason=rate_limited", request_id)
            raise HTTPException(
                status_code=429, detail=TOO_MANY_BAD_KEYS, headers={"Retry-After": str(wait)}
            )

        row = _find_valid_key(presented)
        if row is None:
            limiter.record(address)
            logger.warning("API key rejected request_id=%s reason=invalid_key", request_id)
            raise _unauthorized()

        if scope not in row["scopes"]:
            logger.warning(
                "API key rejected request_id=%s key_id=%s reason=missing_scope", request_id, row["id"]
            )
            raise HTTPException(status_code=403, detail=WRONG_SCOPE)
        if row["workspace_id"].lower() != workspace_id.lower():
            logger.warning(
                "API key rejected request_id=%s key_id=%s reason=wrong_workspace",
                request_id,
                row["id"],
            )
            raise HTTPException(status_code=403, detail=WRONG_WORKSPACE)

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
    """The key's row when it is genuine, active and unexpired; otherwise None."""
    if not keys.looks_like_key(presented):
        return None
    key_hash = keys.hash_key(presented)
    row = repository.get_by_hash(get_admin_client(), key_hash)
    if row is None or not hmac.compare_digest(key_hash, row["key_hash"]):
        return None
    now = datetime.now(UTC)
    expires_at = _parse_time(row["expires_at"])
    if row["revoked_at"] is not None or (expires_at is not None and expires_at <= now):
        return None
    return row

