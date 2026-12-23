from datetime import UTC, datetime
from threading import Lock
from time import monotonic

import httpx
from postgrest.exceptions import APIError
from pydantic import BaseModel

from policydesk_api.integrations.github import GitHubError, get_github_app
from policydesk_api.repositories import administration
from policydesk_api.services import github_app_credentials


class AppHealth(BaseModel):
    state: str
    since: datetime


_lock = Lock()
_cache: tuple[float, AppHealth] | None = None


def details() -> dict:
    """What the Platform owner sees: the App itself. Who installed it, and how their syncing goes, belongs
    to each workspace."""
    app = get_github_app()
    result: dict = {
        "connected": app.configured,
        "source": None,
        "app": None,
        "target": None,
        "manageUrl": None,
        "canReplace": False,
        "checkError": None,
        "checkedAt": datetime.now(UTC),
    }
    try:
        stored = github_app_credentials.load_stored_app()
        if stored:
            result.update(
                source="in_app",
                canReplace=True,
                app={
                    "name": stored.name,
                    "slug": stored.slug,
                    "url": stored.html_url,
                    "createdAt": stored.created_at,
                },
                target={
                    "login": stored.target_login,
                    "type": "Organization" if stored.target_type == "organization" else "User",
                },
            )
        if not app.configured:
            return result
        if not stored:
            slug = app.settings.github_app_slug
            result.update(
                source="server_settings",
                app={
                    "name": slug,
                    "slug": slug,
                    "url": f"{app.web_url}/apps/{slug}",
                    "createdAt": None,
                },
            )
        result["manageUrl"] = app.get_app_info().settings_url
    except (
        GitHubError,
        github_app_credentials.StoredAppUnavailable,
        ValueError,
        httpx.HTTPError,
    ):
        result["checkError"] = "Could not check GitHub App health."
    return result


def public_health() -> AppHealth:
    global _cache
    with _lock:
        if _cache and monotonic() < _cache[0]:
            return _cache[1]
        state = _state()
        since = _cache[1].since if _cache and _cache[1].state == state else datetime.now(UTC)
        health = AppHealth(state=state, since=since)
        _cache = monotonic() + 5, health
        return health


def _state() -> str:
    """ "not_connected", "ok", or "degraded" (the App cannot be checked, or repositories fail to sync)."""
    try:
        failing = administration.rpc("platform_github_sync_health")["failing"]
    except (ValueError, APIError, httpx.HTTPError):
        return "degraded"
    current = details()
    if current["checkError"]:
        return "degraded"
    if not current["connected"]:
        return "not_connected"
    return "degraded" if failing else "ok"
