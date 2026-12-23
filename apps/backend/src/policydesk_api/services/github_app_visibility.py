"""Whether any GitHub account can install the App, asked the way a stranger would.

GitHub answers an anonymous ``GET /apps/{slug}`` with 200 for a public App and 404 for a private one. It
offers no API to change that, so this only reports. Anything else (rate limit, no network, a GitHub
Enterprise that wants a session) is "unknown", which nothing is ever blocked on.
"""

from threading import Lock
from time import monotonic
from typing import Literal
from urllib.parse import quote

import httpx

from policydesk_api.integrations.github import get_github_app
from policydesk_api.services import platform_setup

Visibility = Literal["public", "private", "unknown"]

# Anonymous calls are limited to 60 an hour for this server's address, so answers are kept.
CACHE_SECONDS: dict[str, float] = {"public": 3600, "private": 300, "unknown": 60}
# "Check again" skips the cache, but not more often than this.
RECHECK_SECONDS = 10

_lock = Lock()
_cache: dict[tuple[str, str], tuple[float, Visibility]] = {}


def clear() -> None:
    with _lock:
        _cache.clear()


def for_current_app(user_id: str, refresh: bool = False) -> Visibility:
    app = get_github_app()
    if not app.configured or not app.settings.github_app_slug:
        return "unknown"
    refresh = refresh and platform_setup.is_platform_owner(user_id)
    return check(app.settings.github_app_slug, app.api_url, refresh=refresh)


def check(slug: str, api_url: str, *, refresh: bool = False) -> Visibility:
    key = (api_url.rstrip("/"), slug)
    with _lock:
        cached = _cache.get(key)
    if cached:
        age = monotonic() - cached[0]
        if age < (RECHECK_SECONDS if refresh else CACHE_SECONDS[cached[1]]):
            return cached[1]
    answer = _ask(*key)
    with _lock:
        _cache[key] = monotonic(), answer
    return answer


def _ask(api_url: str, slug: str) -> Visibility:
    try:
        # No Authorization header: the App's own credentials would see it even when it is private.
        response = httpx.get(
            f"{api_url}/apps/{quote(slug, safe='')}",
            headers={"Accept": "application/vnd.github+json", "User-Agent": "policydesk-api"},
            timeout=3,
        )
    except (httpx.HTTPError, httpx.InvalidURL):
        return "unknown"
    if response.status_code == 200:
        return "public"
    return "private" if response.status_code == 404 else "unknown"
