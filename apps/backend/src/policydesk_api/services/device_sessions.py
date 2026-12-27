"""Device hints and live sessions for bearers already verified by Auth."""

import base64
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

import jwt
from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from policydesk_api.core import supabase


class SessionError(HTTPException):
    def __init__(self, status: int, code: str, detail: str):
        super().__init__(status, detail)
        self.code = code


def invalid_session() -> SessionError:
    return SessionError(
        401, "session_invalid", "Your session is invalid or expired. Sign in again."
    )


def unavailable() -> SessionError:
    return SessionError(503, "temporarily_unavailable", "Sign-in is temporarily unavailable.")


def device_label(agent: str) -> str:
    # Only store fixed vocabulary, never any substring supplied by the browser.
    ua = agent[:512].lower()
    browsers = (
        ("edg", "Edge"),
        ("firefox/", "Firefox"),
        ("fxios/", "Firefox"),
        ("opr/", "Opera"),
        ("chrome/", "Chrome"),
        ("crios/", "Chrome"),
        ("safari/", "Safari"),
    )
    systems = (
        ("iphone", "iPhone"),
        ("ipad", "iPad"),
        ("android", "Android"),
        ("windows", "Windows"),
        ("macintosh", "macOS"),
        ("linux", "Linux"),
    )
    browser = next((name for marker, name in browsers if marker in ua), None)
    system = next((name for marker, name in systems if marker in ua), None)
    if browser and system:
        return f"{browser} on {system}"
    return browser or system or "Unknown device"


def _rpc(name: str, user_id: str, session_id: str, **params: Any) -> Any:
    try:
        client = (
            supabase.get_admin_client(session_check=True)
            if name == "check_device_session"
            else supabase.get_admin_client()
        )
        return (
            client.rpc(name, {"p_user": user_id, "p_current": session_id, **params}).execute().data
        )
    except Exception as exc:
        raise unavailable() from exc


def verified_session_id(token: str, user_id: str) -> str:
    # Only after get_user(token) or directly on Auth's token grant response.
    try:
        claims = jwt.decode(token, options={"verify_signature": False})
        session_id = UUID(str(claims.get("session_id")))
        if not session_id.int or claims.get("sub") != user_id or not user_id:
            raise invalid_session()
        return str(session_id)
    except (ValueError, jwt.InvalidTokenError) as exc:
        raise invalid_session() from exc


def require_live(token: str, user_id: str, label: str | None = None, *, touch: bool = True) -> str:
    session_id = verified_session_id(token, user_id)
    if _rpc("check_device_session", user_id, session_id, p_label=label, p_touch=touch) is not True:
        raise invalid_session()
    return session_id


class Device(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
    id: UUID
    device_label: str
    created_at: AwareDatetime
    last_active_at: AwareDatetime
    activity_basis: Literal["request", "refresh", "signIn"]
    is_current: bool


class Page(BaseModel):
    items: list[Device]
    nextCursor: str | None
    currentSessionId: UUID


class Revocation(BaseModel):
    revokedCount: int


def _cursor(after: str) -> tuple[str, str]:
    try:
        stamp, sid = base64.b64decode(after, altchars=b"-_", validate=True).decode().split("|")
        when = datetime.fromisoformat(stamp)
        if when.tzinfo is None:
            raise ValueError
        return when.isoformat(), str(UUID(sid))
    except ValueError as exc:
        raise SessionError(422, "validation_error", "Invalid cursor.") from exc


def list_devices(user_id: str, session_id: str, after: str | None, limit: int) -> Page:
    stamp, sid = _cursor(after) if after is not None else (None, None)
    rows = _rpc(
        "list_device_sessions",
        user_id,
        session_id,
        p_after=stamp,
        p_after_id=sid,
        p_limit=limit + 1,
    )
    if after is None and not rows:
        raise invalid_session()
    cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        cursor = base64.urlsafe_b64encode(
            f"{last['last_active_at']}|{last['id']}".encode()
        ).decode()
    return Page(
        items=[Device(**row, is_current=row["id"] == session_id) for row in rows[:limit]],
        currentSessionId=UUID(session_id),
        nextCursor=cursor,
    )


def revoke(user_id: str, session_id: str, target: UUID | None) -> int:
    if target and str(target) == session_id:
        raise SessionError(409, "current_session", "Use sign out to end this session.")
    count = _rpc(
        "revoke_device_sessions", user_id, session_id, p_target=str(target) if target else None
    )
    if count is None:
        raise invalid_session()
    return count
