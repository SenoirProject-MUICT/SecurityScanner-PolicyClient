"""Platform maintenance mode state, validation, and 5-second per-process caching."""

import base64
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from threading import Lock
from time import monotonic

import httpx
from fastapi import HTTPException, Request
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import create_user_client
from policydesk_api.repositories import maintenance as repository
from policydesk_api.repositories import platform_setup as platform_setup_repository

DEFAULT_MESSAGE = "Zentra is down for planned maintenance. Your policies and reviews are safe."
CACHE_TTL_SECONDS = 5.0
RETRY_AFTER_SECONDS = "30"

_CONTROL_WHITESPACE = re.compile(r"[\t\r\n]+")
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f-\x9f]")


@dataclass(frozen=True)
class MaintenanceState:
    enabled: bool
    message: str
    back_at: str | None


_OFF_STATE = MaintenanceState(enabled=False, message=DEFAULT_MESSAGE, back_at=None)
_FAIL_CLOSED_STATE = MaintenanceState(enabled=True, message=DEFAULT_MESSAGE, back_at=None)
_MAX_TOKEN_LENGTH = 16_384

_state_lock = Lock()
_state_cache: tuple[float, MaintenanceState] | None = None
_state_gen = 0

_owner_lock = Lock()
_owner_cache: tuple[float, str | None] | None = None
_owner_gen = 0


def clear_cache() -> None:
    global _state_cache, _state_gen, _owner_cache, _owner_gen
    with _state_lock:
        _state_cache = None
        _state_gen += 1
    with _owner_lock:
        _owner_cache = None
        _owner_gen += 1


def invalidate_owner_cache() -> None:
    global _owner_cache, _owner_gen
    with _owner_lock:
        _owner_cache = None
        _owner_gen += 1


def sanitize_plain_text(value: str) -> str:
    cleaned = _CONTROL_WHITESPACE.sub(" ", value)
    cleaned = _CONTROL_CHARS.sub("", cleaned)
    return cleaned.strip()


def _format_iso(value: object) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)


def current_state() -> MaintenanceState:
    global _state_cache
    with _state_lock:
        now = monotonic()
        if _state_cache and now < _state_cache[0]:
            return _state_cache[1]
        previous = _state_cache[1] if _state_cache else None
        gen = _state_gen

    try:
        row = repository.read_state()
        state = MaintenanceState(
            enabled=bool(row.get("enabled", False)),
            message=str(row.get("message") or DEFAULT_MESSAGE),
            back_at=_format_iso(row.get("back_at")),
        )
    except RuntimeError:
        # Supabase is not configured in isolated unit tests; keep fail-open off without caching.
        return previous if previous is not None else _OFF_STATE
    except (APIError, httpx.HTTPError):
        # Never cache a DB error fallback for 5s. Fail closed on cold start so a DB restart
        # during maintenance cannot accidentally open the app to non-owners.
        return previous if previous is not None else _FAIL_CLOSED_STATE

    with _state_lock:
        if _state_gen == gen:
            _state_cache = (monotonic() + CACHE_TTL_SECONDS, state)
    return state


def cached_owner_id() -> str | None:
    global _owner_cache
    with _owner_lock:
        now = monotonic()
        if _owner_cache and now < _owner_cache[0]:
            return _owner_cache[1]
        gen = _owner_gen

    try:
        owner_id = platform_setup_repository.read().owner_id
    except (APIError, httpx.HTTPError, RuntimeError):
        # Never re-cache a stale owner ID on DB error; fail closed for owner privileges.
        with _owner_lock:
            if _owner_gen == gen:
                _owner_cache = None
        return None

    with _owner_lock:
        if _owner_gen == gen:
            _owner_cache = (monotonic() + CACHE_TTL_SECONDS, owner_id)
    return owner_id


def is_owner(user_id: str | None) -> bool:
    if not user_id:
        return False
    owner_id = cached_owner_id()
    return owner_id is not None and owner_id == user_id


def _unverified_jwt_sub(token: str) -> str | None:
    """Cheap pre-filter before calling Supabase Auth: extract `sub` from a 3-part JWT.
    Never trusted on its own — callers must still verify cryptographically via `get_user`."""
    if not token or len(token) > _MAX_TOKEN_LENGTH:
        return None
    parts = token.split(".")
    if len(parts) != 3 or not all(parts):
        return None
    try:
        payload_b64 = parts[1]
        padding = "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(payload_b64 + padding).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    sub = payload.get("sub")
    return sub if isinstance(sub, str) and sub else None


def resolve_request_user_id(request: Request) -> str | None:
    owner_id = cached_owner_id()
    if owner_id is None:
        return None
    authorization = request.headers.get("authorization")
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    token = authorization[7:].strip()
    if _unverified_jwt_sub(token) != owner_id:
        return None
    try:
        client = create_user_client(token)
        response = client.auth.get_user(token)
        user = response.user if response else None
        return str(user.id) if user else None
    except Exception:
        return None


def maintenance_detail(state: MaintenanceState) -> dict:
    return {
        "reason": "maintenance",
        "message": state.message,
        "backAt": state.back_at,
    }


def public_status() -> dict:
    state = current_state()
    if not state.enabled:
        return {"enabled": False}
    return {
        "enabled": True,
        "message": state.message,
        "backAt": state.back_at,
    }


def get_platform_maintenance() -> dict:
    row = repository.read_state()
    return {
        "enabled": bool(row.get("enabled", False)),
        "message": str(row.get("message") or DEFAULT_MESSAGE),
        "backAt": _format_iso(row.get("back_at")),
        "note": row.get("note"),
        "startedAt": _format_iso(row.get("started_at")),
        "version": int(row.get("version", 1)),
    }


def set_maintenance(
    user: AuthenticatedUser,
    *,
    enabled: bool,
    message: str,
    back_at: datetime | None,
    note: str | None,
    version: int,
) -> dict:
    fields: dict[str, str] = {}
    cleaned_message = sanitize_plain_text(message)
    if not cleaned_message:
        fields["message"] = "Enter a message to show while maintenance is on."
    elif len(cleaned_message) > 280:
        fields["message"] = "Keep the message to 280 characters or fewer."

    cleaned_note: str | None = None
    if note is not None:
        candidate = sanitize_plain_text(note)
        if len(candidate) > 280:
            fields["note"] = "Keep the note to 280 characters or fewer."
        elif candidate:
            cleaned_note = candidate

    normalized_back_at: str | None = None
    if back_at is not None:
        aware = back_at if back_at.tzinfo is not None else back_at.replace(tzinfo=UTC)
        aware_utc = aware.astimezone(UTC)
        # Never block turning maintenance off because an existing expected-back time has passed.
        currently_enabled = False
        try:
            currently_enabled = bool(repository.read_state().get("enabled", False))
        except (APIError, httpx.HTTPError, RuntimeError):
            currently_enabled = False
        turning_off = currently_enabled and not enabled
        if not turning_off and aware_utc <= datetime.now(UTC):
            fields["backAt"] = "Choose a time in the future."
        normalized_back_at = aware_utc.isoformat()

    if fields:
        raise HTTPException(422, {"fields": fields})

    result = repository.rpc(
        "set_platform_maintenance",
        p_actor=user.id,
        p_name=user.name,
        p_enabled=enabled,
        p_message=cleaned_message,
        p_back_at=normalized_back_at,
        p_note=cleaned_note,
        p_version=version,
    )
    if isinstance(result, dict) and "result" in result:
        if result["result"] == "forbidden":
            raise HTTPException(403, "Only the Platform owner can do this.")
        if result["result"] == "conflict":
            raise HTTPException(409, "Maintenance settings changed in another session. Reload and try again.")
    clear_cache()
    return {
        "enabled": bool(result["enabled"]),
        "message": str(result["message"]),
        "backAt": _format_iso(result.get("backAt")),
        "note": result.get("note"),
        "startedAt": _format_iso(result.get("startedAt")),
        "version": int(result["version"]),
    }
