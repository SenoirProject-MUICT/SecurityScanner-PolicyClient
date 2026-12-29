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
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Request

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core import update_pause
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import require_reviewer_or_above
from policydesk_api.core.version import APP_VERSION
from policydesk_api.repositories import administration

logger = logging.getLogger("policydesk.api.updates")

TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
CACHE_SECONDS = 3600
RETRY_SECONDS = 600
PAGE_SIZE = 100
MAX_PAGES = 5
HISTORY_LIMIT = 100
# Release notes headings the release workflow writes (docs/releasing.md).
MIGRATIONS_HEADING = re.compile(r"^#{1,6}[^\w\n]*database changes\b", re.IGNORECASE | re.MULTILINE)
BREAKING_HEADING = re.compile(r"^#{1,6}[^\w\n]*breaking changes?\b", re.IGNORECASE | re.MULTILINE)
# A release is only offered after the workflow attached the signed manifest and its signature.
RELEASE_ASSETS = frozenset({"release.json", "release.json.sigstore.json"})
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


def get_info(request: Request, *, force: bool = False) -> dict:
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
    releases, info["checkError"] = _releases(force=True) if force else _releases()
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


def start_platform(user: AuthenticatedUser, version: str, request: Request) -> dict:
    if not _enabled():
        raise HTTPException(status_code=403, detail="Updates from the app are turned off here.")
    reason, steps = _blocked(request, version)
    # Browsers always send Origin on a POST. It must be this app's own page.
    if reason or not _is_app_origin(request.headers.get("origin")):
        message = reason or "Updates can only be started from the app on this computer."
        raise HTTPException(400, {"message": message, "manualSteps": steps})
    settings = get_settings()
    directory = Path(settings.update_dir)
    with _starting:
        if (directory / "request.json").exists() or _job_file(directory / "status.json").get(
            "state"
        ) in {"running", "restarting"}:
            raise HTTPException(status_code=409, detail="An update is already starting.")
        if not _is_newer(version, APP_VERSION) or not any(
            item["tag"] == version for item in _releases()[0]
        ):
            raise HTTPException(422, "Choose a known version newer than the installed version.")
        check = _preflight(version)
        if not check.get("ok"):
            raise HTTPException(
                status_code=400,
                detail={
                    "message": check.get("message") or "The update cannot start.",
                    "manualSteps": check.get("manualSteps") or [],
                },
            )
        token = secrets.token_urlsafe(32)
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        pending = directory / "request.json.tmp"
        try:
            pending.write_text(json.dumps({"version": version, "token": token}), "utf-8")
            pending.chmod(0o600)
            _record_update(user, "update.requested", version)
            # The previous result would otherwise be read back as this update's.
            (directory / "status.json").unlink(missing_ok=True)
            pending.replace(directory / "request.json")
        finally:
            pending.unlink(missing_ok=True)
    logger.warning("Update requested version=%s user_id=%s", version, user.id)
    return {"token": token, "from": APP_VERSION, "to": version.removeprefix("v")}


def _record_update(user: AuthenticatedUser, action: str, version: str | None = None) -> None:
    if not administration.rpc(
        "record_platform_update", p_actor=user.id, p_action=action, p_version=version
    ):
        raise HTTPException(403, "Only the Platform owner can do this.")


def platform_info(request: Request, *, force: bool = False) -> dict:
    info = get_info(request, force=force)
    settings = get_settings()
    directory = Path(settings.update_dir) if settings.update_dir else None
    job = None
    installed_at = None
    if directory and _is_local(request):
        status = _job_file(directory / "status.json")
        pending = _job_file(directory / "request.json")
        if status.get("state") == "succeeded" and status.get("to") == APP_VERSION:
            installed_at = status.get("finishedAt")
        current = pending or status
        if current.get("token"):
            job = {
                "token": current["token"],
                "to": current.get("to") or current.get("version", "").removeprefix("v"),
                "state": current.get("state") or "pending",
            }
    return {
        **info,
        "installedAt": installed_at,
        "releasesBehind": len(info["releases"]),
        "checkedAt": _cache.get("checked_at") if info["enabled"] else None,
        "job": job,
    }


def _job_file(path: Path) -> dict:
    try:
        data = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def check_platform_release(user: AuthenticatedUser, request: Request) -> dict:
    _record_update(user, "update.checked")
    return platform_info(request, force=True)


def progress(token: str, request: Request) -> dict:
    # No sign-in here: the database may be restarting. The token was handed to the admin who started it.
    settings = get_settings()
    # On a server the owner watches from another computer, so there the token alone decides.
    server = settings.install_kind == "server"
    if not settings.update_dir or not (server or _is_local(request)):
        raise HTTPException(status_code=404, detail="Not found.")
    directory = Path(settings.update_dir)
    status = _job_file(directory / "status.json")
    if not _has_token(status, token):
        asked = _job_file(directory / "request.json") if server else {}
        if not _has_token(asked, token):
            raise HTTPException(status_code=404, detail="No update is running.")
        status = {
            "state": "waiting",
            "from": APP_VERSION,
            "to": str(asked.get("version", "")).removeprefix("v"),
            "steps": [],
            "message": "",
            "log": [],
            "rolledBack": False,
        }
    steps = status.get("steps")
    return {
        **{key: status.get(key) for key in ("state", "from", "to", "message", "log", "rolledBack")},
        # Only the named fields: this answer needs no sign-in.
        "steps": [
            {key: step[key] for key in ("id", "label", "state", "detail") if key in step}
            for step in (steps if isinstance(steps, list) else [])
            if isinstance(step, dict)
        ],
        "installKind": settings.install_kind,
        "paused": update_pause.active(),
        "startedAt": status.get("startedAt"),
    }


def _has_token(job: dict, token: str) -> bool:
    saved = job.get("token")
    return (
        isinstance(saved, str)
        and bool(saved)
        and hmac.compare_digest(saved.encode(), token.encode())
    )


def _enabled() -> bool:
    # Only an app started by `pnpm start` checks: a hosted deployment is updated by its operator.
    settings = get_settings()
    return settings.update_check and bool(settings.update_dir)


def _releases_url() -> str:
    return f"https://github.com/{get_settings().update_repository}/releases"


def _releases(*, force: bool = False) -> tuple[list[dict], str | None]:
    """Published releases, newest version first. On failure, the last ones seen and why."""
    settings = get_settings()
    key = f"{settings.update_api_url}/{settings.update_repository}"
    with _lock:
        if not force and _cache["key"] == key and time.monotonic() < _cache["expires"]:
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
            checked_at=datetime.now(UTC).isoformat(),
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


def _has_release_files(data: dict) -> bool:
    assets = data.get("assets") or []
    names = {
        asset.get("name")
        for asset in assets
        if isinstance(asset, dict) and isinstance(asset.get("name"), str)
    }
    return RELEASE_ASSETS <= names


def _map_release(data: dict) -> dict | None:
    tag = data["tag_name"]
    if (
        not TAG.fullmatch(tag)
        or data.get("draft")
        or data.get("prerelease")
        or not _has_release_files(data)
    ):
        return None
    url = data.get("html_url") or ""
    full_notes = data.get("body") or ""
    notes = full_notes[:20000]
    return {
        "tag": tag,
        "version": tag[1:],
        "name": str(data.get("name") or "").strip()[:120],
        "notes": notes,
        "url": url if url.startswith("https://") else "",
        "publishedAt": data.get("published_at"),
        # Scan the full description: the heading can sit past the displayed prefix.
        "hasMigrations": bool(MIGRATIONS_HEADING.search(full_notes)),
        "breaking": bool(BREAKING_HEADING.search(full_notes)),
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
                "Stop Zentra with Ctrl+C.",
                f"git fetch origin tag {tag} && git checkout {tag}",
                "pnpm install:all",
                "Apply any new migrations to your Supabase project (docs/supabase-setup.md).",
                "pnpm start",
            ],
        )
    if settings.update_blocked == "lan" or not _is_local(request):
        return (
            "Updates can only be started on the computer that runs Zentra, without network access.",
            [
                'On that computer, stop Zentra with Ctrl+C and run "pnpm update-app".',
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
