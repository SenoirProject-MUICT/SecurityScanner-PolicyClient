"""Checks for a newer GitHub release and asks `pnpm start` to install it.

The API never downloads or runs anything itself: it records the wanted version, and
scripts/update.mjs (which verifies it again) does the work.
"""

import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import stat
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

TAG = re.compile(r"v(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})")
PLAIN_VERSION = re.compile(r"^(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})$")
MAX_REQUEST_BYTES = 4096
MAX_STATUS_BYTES = 256 * 1024
UPDATE_HELPER_ACTOR = "Update helper"
CACHE_SECONDS = 3600
RETRY_SECONDS = 600
PAGE_SIZE = 100
MAX_PAGES = 5
HISTORY_LIMIT = 100
# Release notes headings the release workflow writes (docs/releasing.md).
MIGRATIONS_HEADING = re.compile(r"^#{1,6}[^\w\n]*database changes\b", re.IGNORECASE | re.MULTILINE)
BREAKING_HEADING = re.compile(r"^#{1,6}[^\w\n]*breaking changes?\b", re.IGNORECASE | re.MULTILINE)
# A release is only offered after the workflow attached the signed manifest and its signature.
# Server installs also download the Compose and config files referenced by release.json.
RELEASE_ASSETS = frozenset({"release.json", "release.json.sigstore.json"})
SERVER_RELEASE_ASSETS = RELEASE_ASSETS | frozenset(
    {
        "compose.yml",
        "compose.ports.yml",
        "compose.proxy.yml",
        "roles.sql",
        "pg_hba.conf",
        "Caddyfile",
    }
)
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
    settings = get_settings()
    server = settings.install_kind == "server"
    reason, steps = _blocked(request, version)
    # Browsers always send Origin on a POST. It must be this app's own page.
    if reason or not _is_app_origin(request.headers.get("origin"), allow_remote=server):
        default_msg = (
            "Updates can only be started from Zentra."
            if server
            else "Updates can only be started from the app on this computer."
        )
        raise HTTPException(400, {"message": reason or default_msg, "manualSteps": steps})
    directory = Path(settings.update_dir)
    if server and not _is_valid_dir(directory):
        raise HTTPException(
            status_code=400,
            detail={
                "message": "Updates from the app are not available on this server.",
                "manualSteps": ["On the server, run sudo zentra update."],
            },
        )
    if not TAG.fullmatch(version):
        raise HTTPException(422, "Choose a known version newer than the installed version.")
    with _starting:
        req_path = directory / "request.json"
        processing_path = directory / PROCESSING_FILE
        if (
            _path_exists_no_follow(req_path)
            or (server and _path_exists_no_follow(processing_path))
            or _job_file(directory / "status.json").get("state") in {"running", "restarting"}
        ):
            raise HTTPException(status_code=409, detail="An update is already running.")
        if not _is_newer(version, APP_VERSION) or not any(
            item["tag"] == version for item in _releases()[0]
        ):
            raise HTTPException(422, "Choose a known version newer than the installed version.")
        if not server:
            check = _preflight(version)
            if not check.get("ok"):
                raise HTTPException(
                    status_code=400,
                    detail={
                        "message": check.get("message") or "The update cannot start.",
                        "manualSteps": check.get("manualSteps") or [],
                    },
                )
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        token = secrets.token_urlsafe(32)
        payload: dict[str, str] = {"version": version, "token": token}
        if server:
            payload["askedBy"] = user.id
            previous_status = _job_file(directory / "status.json")
            if previous_status and not _record_outcome_if_new_locked(directory, previous_status):
                raise HTTPException(
                    status_code=503,
                    detail="Could not record the previous update result. Try again.",
                )
        _record_update(user, "update.requested", version)
        # The previous result would otherwise be read back as this update's.
        (directory / "status.json").unlink(missing_ok=True)
        _write_atomic_json(req_path, payload, mode=0o600)
    logger.warning("Update requested version=%s user_id=%s", version, user.id)
    return {"token": token, "from": APP_VERSION, "to": version.removeprefix("v")}


def cancel_platform(user: AuthenticatedUser, request: Request, token: str | None = None) -> dict:
    if not _enabled():
        raise HTTPException(status_code=403, detail="Updates from the app are turned off here.")
    settings = get_settings()
    if settings.install_kind != "server":
        raise HTTPException(
            status_code=403,
            detail="Cancelling updates from the app is only available on server installs.",
        )
    server = True
    reason, steps = _blocked(request, f"v{APP_VERSION}")
    if reason or not _is_app_origin(request.headers.get("origin"), allow_remote=server):
        default_msg = (
            "Updates can only be cancelled from Zentra."
            if server
            else "Updates can only be cancelled from the app on this computer."
        )
        raise HTTPException(400, {"message": reason or default_msg, "manualSteps": steps})
    directory = Path(settings.update_dir)
    if not _is_valid_dir(directory):
        raise HTTPException(status_code=404, detail="No pending update to cancel.")
    with _starting:
        req_path = directory / "request.json"
        status = _job_file(directory / "status.json")
        try:
            entry = os.lstat(req_path)
        except FileNotFoundError:
            if (server and _path_exists_no_follow(directory / PROCESSING_FILE)) or status.get(
                "state"
            ) in {"running", "restarting"}:
                raise HTTPException(
                    status_code=409,
                    detail="The update has already started and can't be cancelled.",
                ) from None
            raise HTTPException(status_code=404, detail="No pending update to cancel.") from None
        if not stat.S_ISREG(entry.st_mode):
            raise HTTPException(
                status_code=409,
                detail="The update request can't be cancelled.",
            )
        pending = _job_file(req_path, limit=MAX_REQUEST_BYTES)
        pending_token = pending.get("token")
        if token is not None and not _has_token(pending, token):
            raise HTTPException(
                status_code=409,
                detail="That update request is no longer pending.",
            )
        if status.get("state") in {"running", "restarting"} and (
            not isinstance(pending_token, str) or _has_token(status, pending_token)
        ):
            raise HTTPException(
                status_code=409,
                detail="The update has already started and can't be cancelled.",
            )
        raw_version = pending.get("version")
        cancelled_version = (
            raw_version if isinstance(raw_version, str) and TAG.fullmatch(raw_version) else None
        )
        try:
            os.unlink(req_path)
        except FileNotFoundError:
            raise HTTPException(
                status_code=409,
                detail="The update has already started and can't be cancelled.",
            ) from None
    after = {"version": cancelled_version} if cancelled_version else {}
    try:
        administration.insert_update_audit(
            actor_id=user.id,
            actor_name=user.name,
            action="update.cancelled",
            after=after,
        )
    except Exception:  # noqa: BLE001 - cancel already removed the request file
        logger.warning("Could not record update.cancelled audit event")
    logger.warning(
        "Update cancelled version=%s user_id=%s", cancelled_version or "unknown", user.id
    )
    return {"cancelled": True, "version": cancelled_version}


def _record_update(user: AuthenticatedUser, action: str, version: str | None = None) -> None:
    if not administration.rpc(
        "record_platform_update", p_actor=user.id, p_action=action, p_version=version
    ):
        raise HTTPException(403, "Only the Platform owner can do this.")


def platform_info(request: Request, *, force: bool = False) -> dict:
    info = get_info(request, force=force)
    settings = get_settings()
    server = settings.install_kind == "server"
    directory = Path(settings.update_dir) if settings.update_dir else None
    job = None
    installed_at = None
    if directory and (server or _is_local(request)):
        status = _job_file(directory / "status.json")
        pending = _pending_request(directory, include_processing=server)
        if server and status:
            _record_outcome_if_new(directory, status)
        if status.get("state") == "succeeded" and status.get("to") == APP_VERSION:
            installed_at = status.get("finishedAt")
        if pending.get("token"):
            job = {
                "token": pending["token"],
                "to": str(pending.get("version", "")).removeprefix("v"),
                "state": "waiting" if server else "pending",
            }
        elif status.get("token"):
            job = {
                "token": status["token"],
                "to": status.get("to") or str(status.get("version", "")).removeprefix("v"),
                "state": status.get("state") or "pending",
            }
    return {
        **info,
        "installKind": settings.install_kind,
        "installedAt": installed_at,
        "releasesBehind": len(info["releases"]),
        "checkedAt": _cache.get("checked_at") if info["enabled"] else None,
        "job": job,
    }


def _record_outcome_if_new_locked(directory: Path, status: dict) -> bool:
    state = status.get("state")
    token = status.get("token")
    if (
        state not in {"succeeded", "failed"}
        or status.get("paused") is True
        or not isinstance(token, str)
        or not token
        or not _is_valid_dir(directory)
    ):
        return True
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    marker_path = directory / "audited.json"
    previous = _job_file(marker_path, limit=MAX_REQUEST_BYTES)
    if previous.get("tokenHash") == token_hash and previous.get("state") == state:
        return True
    after: dict[str, object] = {}
    from_ver = status.get("from")
    to_ver = status.get("to")
    if isinstance(from_ver, str) and PLAIN_VERSION.fullmatch(from_ver):
        after["from"] = from_ver
    if isinstance(to_ver, str) and PLAIN_VERSION.fullmatch(to_ver):
        after["version"] = f"v{to_ver}"
    after["rolledBack"] = status.get("rolledBack") is True
    try:
        administration.insert_update_audit(
            actor_id=None,
            actor_name=UPDATE_HELPER_ACTOR,
            action=f"update.{state}",
            after=after,
        )
    except Exception:  # noqa: BLE001 - retry on the next status poll
        logger.warning("Could not record update.%s audit event", state)
        return False
    try:
        _write_atomic_json(
            marker_path,
            {"tokenHash": token_hash, "state": state},
            mode=0o600,
        )
    except OSError:
        logger.warning("Could not persist update audit marker")
    return True


def _record_outcome_if_new(directory: Path, status: dict) -> None:
    with _starting:
        _record_outcome_if_new_locked(directory, status)


PROCESSING_FILE = ".request.processing"


def _pending_request(directory: Path, *, include_processing: bool) -> dict:
    pending = _job_file(directory / "request.json", limit=MAX_REQUEST_BYTES)
    if pending.get("token") or not include_processing:
        return pending
    return _job_file(directory / PROCESSING_FILE, limit=MAX_REQUEST_BYTES)


def _path_exists_no_follow(path: Path) -> bool:
    try:
        os.lstat(path)
        return True
    except FileNotFoundError:
        return False


def _is_valid_dir(directory: Path) -> bool:
    try:
        entry = os.lstat(directory)
    except OSError:
        return False
    return stat.S_ISDIR(entry.st_mode)


def _write_atomic_json(path: Path, payload: dict, *, mode: int = 0o600) -> None:
    if not _is_valid_dir(path.parent):
        raise OSError("Update directory is not a valid directory.")
    data = json.dumps(payload).encode("utf-8")
    tmp_path = path.parent / f".{path.name}.{secrets.token_hex(8)}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp_path, flags, mode)
    try:
        try:
            view = memoryview(data)
            written = 0
            while written < len(data):
                written += os.write(fd, view[written:])
            os.fchmod(fd, mode)
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp_path, path)
        dir_fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        except OSError:
            pass
        finally:
            os.close(dir_fd)
    finally:
        tmp_path.unlink(missing_ok=True)


def _job_file(path: Path, *, limit: int = MAX_STATUS_BYTES) -> dict:
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    fd: int | None = None
    try:
        fd = os.open(path, flags)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            return {}
        raw = os.read(fd, info.st_size + 1)
        if len(raw) > limit:
            return {}
        data = json.loads(raw.decode("utf-8"))
    except (OSError, ValueError):
        return {}
    finally:
        if fd is not None:
            os.close(fd)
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
        asked = _pending_request(directory, include_processing=True) if server else {}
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
    key = f"{settings.install_kind}:{settings.update_api_url}/{settings.update_repository}"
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
    server = settings.install_kind == "server"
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
        found += [release for item in items if (release := _map_release(item, server=server))]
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


def _has_release_files(data: dict, *, server: bool = False) -> bool:
    assets = data.get("assets")
    if not isinstance(assets, list):
        return False
    names: set[str] = set()
    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = asset.get("name")
        if not isinstance(name, str):
            continue
        if "state" in asset and asset["state"] != "uploaded":
            continue
        if "size" in asset and (
            isinstance(asset["size"], bool)
            or not isinstance(asset["size"], int)
            or asset["size"] <= 0
        ):
            continue
        names.add(name)
    required = SERVER_RELEASE_ASSETS if server else RELEASE_ASSETS
    return required <= names


def _map_release(data: dict, *, server: bool = False) -> dict | None:
    if not isinstance(data, dict):
        return None
    tag = data.get("tag_name")
    if (
        not isinstance(tag, str)
        or not TAG.fullmatch(tag)
        or data.get("draft")
        or data.get("prerelease")
        or not _has_release_files(data, server=server)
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
    if settings.install_kind == "server":
        return None, []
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


def _is_app_origin(origin: str | None, *, allow_remote: bool = False) -> bool:
    return (
        bool(origin)
        and origin in get_settings().cors_origins
        and (allow_remote or _hostname(origin) in LOOPBACK_HOSTS)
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
