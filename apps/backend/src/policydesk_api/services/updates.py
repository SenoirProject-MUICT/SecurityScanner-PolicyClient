"""Checks for a newer GitHub release and asks `pnpm start` to install it.

The API never downloads or runs anything itself: it records the wanted version, and
scripts/update.mjs (which verifies it again) does the work.
"""

import hmac
import json
import logging
import os
import re
import secrets
import subprocess
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Request

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import (
    is_active_owner,
    require_reviewer_or_above,
    require_security_admin_or_owner,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.version import APP_VERSION

logger = logging.getLogger("policydesk.api.updates")

WRITE_UPDATES = "Only a security admin or the owner can update Policy Desk."
SERVER_ADMIN_ONLY = "Only instance admins can manage Policy Desk updates."
TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
CACHE_SECONDS = 3600
RETRY_SECONDS = 600
PAGE_SIZE = 100
MAX_PAGES = 5
HISTORY_LIMIT = 100
# Release notes headings the release workflow writes (docs/releasing.md).
MIGRATIONS_HEADING = re.compile(r"^#{1,6}[^\w\n]*database changes\b", re.IGNORECASE | re.MULTILINE)
BREAKING_HEADING = re.compile(r"^#{1,6}[^\w\n]*breaking changes?\b", re.IGNORECASE | re.MULTILINE)
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
# A proxy or tunnel on this computer makes outside requests look local; these headers give it away.
FORWARDING_HEADERS = (
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-real-ip",
    "cf-connecting-ip",
)
ROOT = Path(__file__).parents[5]

_lock = threading.Lock()
_cache: dict[str, Any] = {"key": None, "expires": 0.0, "releases": None, "error": None}
_starting = threading.Lock()


def get_info(user: AuthenticatedUser, workspace_id: str, request: Request) -> dict:
    _require_update_admin(user, workspace_id)
    info: dict[str, Any] = {
        "currentVersion": APP_VERSION,
        "enabled": _enabled(),
        "latest": None,
        "releases": [],
        "releasesUrl": _releases_url(),
        "updateAvailable": False,
        "canUpdate": False,
        "blockedReason": None,
        "manualSteps": [],
        "checkError": None,
    }
    if not info["enabled"]:
        return info
    releases, info["checkError"] = _releases()
    # Every release the update would bring, newest first.
    info["releases"] = [item for item in releases if _is_newer(item["tag"], APP_VERSION)]
    info["latest"] = releases[0] if releases else None
    info["updateAvailable"] = bool(info["releases"])
    if info["updateAvailable"]:
        info["blockedReason"], info["manualSteps"] = _blocked(request, releases[0]["tag"])
        info["canUpdate"] = info["blockedReason"] is None
    return info


def get_history(user: AuthenticatedUser, workspace_id: str) -> dict:
    """Release notes up to the installed version, for every member."""
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    releases, error = _releases() if _enabled() else ([], None)
    installed = [item for item in releases if not _is_newer(item["tag"], APP_VERSION)]
    return {
        "currentVersion": APP_VERSION,
        "enabled": _enabled(),
        "releases": installed[:HISTORY_LIMIT],
        "releasesUrl": _releases_url(),
        "checkError": error,
    }


def start(user: AuthenticatedUser, workspace_id: str, version: str, request: Request) -> dict:
    _require_update_admin(user, workspace_id)
    if not _enabled():
        raise HTTPException(status_code=403, detail="Updates from the app are turned off here.")
    reason, _ = _blocked(request, version)
    # Browsers always send Origin on a POST. It must be this app's own page.
    if reason or not _is_app_origin(request.headers.get("origin")):
        raise HTTPException(
            status_code=403,
            detail=reason or "Updates can only be started from the app on this computer.",
        )
    settings = get_settings()
    directory = Path(settings.update_dir)
    with _starting:
        if (directory / "request.json").exists():
            raise HTTPException(status_code=409, detail="An update is already starting.")
        check = _preflight(version)
        if not check.get("ok"):
            raise HTTPException(
                status_code=409,
                detail={
                    "message": check.get("message") or "The update cannot start.",
                    "manualSteps": check.get("manualSteps") or [],
                },
            )
        token = secrets.token_urlsafe(32)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        # The previous result would otherwise be read back as this update's.
        (directory / "status.json").unlink(missing_ok=True)
        pending = directory / "request.json.tmp"
        pending.write_text(json.dumps({"version": version, "token": token}), "utf-8")
        pending.chmod(0o600)
        pending.replace(directory / "request.json")
    logger.warning("Update requested version=%s user_id=%s", version, user.id)
    return {"token": token, "from": APP_VERSION, "to": version.removeprefix("v")}


def progress(token: str, request: Request) -> dict:
    # No sign-in here: the database may be restarting. The token was handed to the admin who started it.
    if not get_settings().update_dir or not _is_local(request):
        raise HTTPException(status_code=404, detail="Not found.")
    try:
        status = json.loads((Path(get_settings().update_dir) / "status.json").read_text("utf-8"))
    except (OSError, ValueError) as error:
        raise HTTPException(status_code=404, detail="No update is running.") from error
    if not status.get("token") or not hmac.compare_digest(status["token"].encode(), token.encode()):
        raise HTTPException(status_code=404, detail="No update is running.")
    return {
        key: status.get(key)
        for key in ("state", "from", "to", "steps", "message", "log", "rolledBack")
    }


def _require_update_admin(user: AuthenticatedUser, workspace_id: str) -> None:
    """Require write access in this workspace and server-level update authority.

    The fallback update authority is the owner of the workspace created first on
    this installation — by default the person who set it up.
    """
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_UPDATES)
    allowed_emails = {
        email.strip().lower() for email in get_settings().update_admin_emails if email.strip()
    }
    if allowed_emails:
        if (user.email or "").strip().lower() not in allowed_emails:
            raise HTTPException(status_code=403, detail=SERVER_ADMIN_ONLY)
        return
    admin: Any = get_admin_client()
    primary_rows: list[dict[str, Any]] = (
        admin.table("workspaces")
        .select("id")
        .order("created_at")
        .order("id")
        .limit(1)
        .execute()
        .data
        or []
    )
    primary_id = str(primary_rows[0]["id"]) if primary_rows else ""
    if not primary_id or not is_active_owner(admin, primary_id, user.id):
        raise HTTPException(status_code=403, detail=SERVER_ADMIN_ONLY)


def _enabled() -> bool:
    # Only an app started by `pnpm start` checks: a hosted deployment is updated by its operator.
    settings = get_settings()
    return settings.update_check and bool(settings.update_dir)


def _releases_url() -> str:
    return f"https://github.com/{get_settings().update_repository}/releases"


def _releases() -> tuple[list[dict], str | None]:
    """Published releases, newest version first. On failure, the last ones seen and why."""
    settings = get_settings()
    key = f"{settings.update_api_url}/{settings.update_repository}"
    with _lock:
        if _cache["key"] == key and time.monotonic() < _cache["expires"]:
            return _cache["releases"], _cache["error"]
        releases = _cache["releases"] if _cache["key"] == key else None
        error = None
        try:
            releases = _fetch_releases()
            _save_releases(key, releases)
        except _RateLimited:
            error = "GitHub is limiting requests from this network. It will be checked again later."
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
            error = "Could not reach GitHub to check for updates."
        if error:
            logger.info("Update check failed: %s", error)
            if releases is None:
                releases = _load_releases(key)
        _cache.update(
            key=key,
            releases=releases or [],
            error=error,
            expires=time.monotonic() + (RETRY_SECONDS if error else CACHE_SECONDS),
        )
        return _cache["releases"], error


class _RateLimited(Exception):
    pass


def _fetch_releases() -> list[dict]:
    settings = get_settings()
    url = f"{settings.update_api_url.rstrip('/')}/repos/{settings.update_repository}/releases"
    found: list[dict] = []
    for page in range(1, MAX_PAGES + 1):
        response = httpx.get(
            url,
            params={"per_page": PAGE_SIZE, "page": page},
            headers={"Accept": "application/vnd.github+json", "User-Agent": "policydesk-updater"},
            timeout=5,
        )
        if response.status_code == 404:
            break  # No releases, or no such repository.
        if response.status_code in (403, 429):
            raise _RateLimited
        response.raise_for_status()
        items = response.json()
        found += [release for release in map(_map_release, items) if release]
        if len(items) < PAGE_SIZE:
            break
    return sorted(found, key=lambda item: _parts(item["tag"]), reverse=True)


def _save_releases(key: str, releases: list[dict]) -> None:
    # So the notes are still there when the app next starts without a network.
    try:
        directory = Path(get_settings().update_dir)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        (directory / "releases.json").write_text(
            json.dumps({"key": key, "releases": releases[:HISTORY_LIMIT]}), "utf-8"
        )
    except OSError:
        logger.info("Could not cache the release notes")


def _load_releases(key: str) -> list[dict] | None:
    try:
        saved = json.loads((Path(get_settings().update_dir) / "releases.json").read_text("utf-8"))
        return saved["releases"] if saved["key"] == key else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _map_release(data: dict) -> dict | None:
    tag = data["tag_name"]
    if not TAG.fullmatch(tag) or data.get("draft") or data.get("prerelease"):
        return None
    url = data.get("html_url") or ""
    notes = (data.get("body") or "")[:20000]
    return {
        "tag": tag,
        "version": tag[1:],
        "name": str(data.get("name") or "").strip()[:120],
        "notes": notes,
        "url": url if url.startswith("https://") else "",
        "publishedAt": data.get("published_at"),
        "hasMigrations": bool(MIGRATIONS_HEADING.search(notes)),
        "breaking": bool(BREAKING_HEADING.search(notes)),
    }


def _parts(tag: str) -> tuple[int, ...]:
    match = TAG.fullmatch(tag)
    return tuple(map(int, match.groups())) if match else (0, 0, 0)


def _is_newer(tag: str, current: str) -> bool:
    return _parts(tag) > _parts(f"v{current}")


def _blocked(request: Request, tag: str) -> tuple[str | None, list[str]]:
    """Why this request may not update from the app, and what to do instead."""
    settings = get_settings()
    if settings.update_blocked == "hosted":
        return (
            "This installation uses a hosted Supabase, so it is updated by hand.",
            [
                "Stop Policy Desk with Ctrl+C.",
                f"git fetch origin tag {tag} && git checkout {tag}",
                "pnpm install:all",
                "Apply any new migrations to your Supabase project (docs/supabase-setup.md).",
                "pnpm start",
            ],
        )
    if settings.update_blocked == "lan" or not _is_local(request):
        return (
            "Updates can only be started on the computer that runs Policy Desk, without network access.",
            [
                'On that computer, stop Policy Desk with Ctrl+C and run "pnpm update-app".',
                'Then run "pnpm start" again.',
            ],
        )
    return None, []


def _is_local(request: Request) -> bool:
    if (
        get_settings().update_blocked
        or not request.client
        or request.client.host not in {"127.0.0.1", "::1"}
    ):
        return False
    if any(name in request.headers for name in FORWARDING_HEADERS):
        return False
    # The Host check stops other sites from reaching the API through DNS rebinding.
    return _hostname(f"http://{request.headers.get('host', '')}") in LOOPBACK_HOSTS


def _is_app_origin(origin: str | None) -> bool:
    return (
        bool(origin)
        and origin in get_settings().cors_origins
        and _hostname(origin) in LOOPBACK_HOSTS
    )


def _hostname(url: str) -> str | None:
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


def _preflight(version: str) -> dict:
    """The updater's own checks (clean git clone, real release), run while the app is still up."""
    try:
        result = subprocess.run(
            [
                get_settings().update_node or "node",
                str(ROOT / "scripts" / "update.mjs"),
                "--preflight",
                "--version",
                version,
            ],
            cwd=ROOT,
            env=os.environ.copy(),
            capture_output=True,
            text=True,
            timeout=360,
            check=False,
        )
        return json.loads(result.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        logger.exception("Update preflight failed")
        return {
            "ok": False,
            "message": 'The update could not be checked. See the terminal running "pnpm start".',
        }
