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
_cache: tuple[float, dict, AppHealth] | None = None


def details() -> dict:
    return _snapshot()[0]


def public_health() -> AppHealth:
    return _snapshot()[1]


def _snapshot() -> tuple[dict, AppHealth]:
    global _cache
    with _lock:
        if _cache and monotonic() < _cache[0]:
            return _cache[1], _cache[2]
        data, state = _read()
        since = _cache[2].since if _cache and _cache[2].state == state else data["checkedAt"]
        health = AppHealth(state=state, since=since)
        _cache = monotonic() + 5, data, health
        return data, health


def _read() -> tuple[dict, str]:
    app = get_github_app()
    sync = None
    state = "not_connected"
    result = {
        "connected": app.configured,
        "source": None,
        "app": None,
        "target": None,
        "installation": None,
        "manageUrl": None,
        "sync": sync,
        "canReplace": False,
        "checkError": None,
        "checkedAt": datetime.now(UTC),
    }
    try:
        sync = result["sync"] = administration.rpc("platform_github_sync_health")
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
            return result, state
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
        installations = app.list_app_installations()
        if stored and stored.target_login:
            target_type = "Organization" if stored.target_type == "organization" else "User"
            installations = [
                item
                for item in installations
                if item.account_login.casefold() == stored.target_login.casefold()
                and item.account_type == target_type
            ]
        installation = next((item for item in installations if not item.suspended), None)
        if installation is None and installations:
            installation = installations[0]
        if installation:
            result["target"] = {
                "login": installation.account_login,
                "type": installation.account_type,
            }
            result["installation"] = "suspended" if installation.suspended else "active"
            state = (
                "suspended" if installation.suspended else "degraded" if sync["failing"] else "ok"
            )
        else:
            result["installation"] = state = "uninstalled"
    except (
        GitHubError,
        github_app_credentials.StoredAppUnavailable,
        ValueError,
        APIError,
        httpx.HTTPError,
    ):
        result["checkError"] = "Could not check GitHub App health."
        state = "degraded"
    return result, state
