"""Release notes for the signed-in person and which release they have read.

Releases come from services.updates (same GitHub source, cache and saved copy as the update
check), so a GitHub failure never breaks this: it answers with the saved copy and the reason.
Everything here is scoped to the caller's own id; no id is ever taken from the request.
"""

import logging
from datetime import datetime
from functools import lru_cache

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.rate_limit import RateLimiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.version import APP_VERSION
from policydesk_api.repositories import profiles as repository
from policydesk_api.services import updates

logger = logging.getLogger("policydesk.api.whats_new")

RELEASE_LIMIT = 20
WRITES_PER_MINUTE = 10
MAX_PART_DIGITS = 9


@lru_cache
def _limiter() -> RateLimiter:
    return RateLimiter(60, 10_000)


def reset_limiter() -> None:
    _limiter.cache_clear()


def get_state(user: AuthenticatedUser) -> dict:
    enabled = updates._enabled()
    releases: list[dict] = []
    error = None
    if enabled:
        found, error = updates._releases()
        releases = [r for r in found if not updates._is_newer(r["tag"], APP_VERSION)][
            :RELEASE_LIMIT
        ]
    last_read = repository.get_account_settings(get_admin_client(), user.id).get(
        "whats_new_read_version"
    )
    return {
        "currentVersion": APP_VERSION,
        "enabled": enabled,
        "releasesUrl": updates._releases_url(),
        "checkError": error,
        "savedAt": None,
        "lastReadVersion": last_read,
        "unread": _unread(releases, last_read, user.created_at),
        "releases": [_public(release) for release in releases],
    }


def mark_read(user: AuthenticatedUser, version: str) -> dict:
    limiter = _limiter()
    key = f"whats-new:{user.id}"
    wait = limiter.retry_after(key, WRITES_PER_MINUTE)
    if wait is not None:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Try again in a minute.",
            headers={"Retry-After": str(wait)},
        )
    limiter.record(key)
    installed = {
        release["version"]
        for release in (updates._releases()[0] if updates._enabled() else [])
        if not updates._is_newer(release["tag"], APP_VERSION)
    }
    if version not in installed:
        raise HTTPException(status_code=422, detail="That version is not an installed release.")
    admin = get_admin_client()
    existing = repository.get_account_settings(admin, user.id).get("whats_new_read_version")
    newest = version if not existing or _key(version) > _key(existing) else existing
    if newest != existing:
        repository.set_whats_new_read_version(admin, user.id, newest)
    return {"lastReadVersion": newest}


def _unread(releases: list[dict], last_read: str | None, created_at: str | None) -> str | None:
    if not releases:
        return None
    newest = releases[0]
    if last_read:
        return newest["version"] if _key(newest["version"]) > _key(last_read) else None
    # Never read anything: only releases published after the account existed count, so someone
    # who just joined is not told about a release that predates them.
    published, joined = _time(newest.get("publishedAt")), _time(created_at)
    return newest["version"] if published and joined and published > joined else None


def _public(release: dict) -> dict:
    return {
        "version": release["version"],
        "tag": release["tag"],
        "name": release.get("name") or "",
        "publishedAt": release.get("publishedAt"),
        "notes": release.get("notes") or "",
        "url": release.get("url") or "",
    }


def _key(version: str) -> tuple[int, ...]:
    """Numeric major.minor.patch by plain string checks (no regex: the input is untrusted)."""
    core = version.split("-", 1)[0].split("+", 1)[0]
    parts = core.split(".")
    if len(parts) != 3 or not all(
        0 < len(part) <= MAX_PART_DIGITS and part.isascii() and part.isdigit() for part in parts
    ):
        return (0, 0, 0)
    return tuple(int(part) for part in parts)


def _time(value: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")) if value else None
    except ValueError:
        return None
