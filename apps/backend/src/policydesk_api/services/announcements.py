"""Announcements service (KAN-122 / B3).

All announcement authorization rules live in the four helpers at the top of this module so every
route and review pass can inspect them in one place:
- ``require_workspace_announcement_reader``: any active member of the workspace.
- ``require_workspace_announcement_writer``: the workspace owner only.
- ``require_workspace_announcement_confirmations_viewer``: the workspace owner only.
- ``require_platform_announcement_manager``: the platform owner only.
"""

import logging
import math
import threading
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.errors import CodedError
from policydesk_api.core.permissions import (
    OWNER,
    is_active_owner,
    require_owner,
    require_reviewer_or_above,
)
from policydesk_api.core.rate_limit import get_announcement_write_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import announcements as repo
from policydesk_api.schemas.announcements import (
    AnnouncementCreateInput,
    AnnouncementUpdateInput,
    has_disallowed_hidden_chars,
    sanitize_platform_author_name,
    sanitize_workspace_author_name,
    validate_window,
)
from policydesk_api.services import notifications, platform_setup

logger = logging.getLogger("policydesk.api.announcements")

NOT_FOUND = "Announcement not found."
WORKSPACE_WRITE_FORBIDDEN = "Only the workspace owner can manage announcements."
WORKSPACE_CONFIRMATIONS_FORBIDDEN = "Only the workspace owner can see who confirmed."
PLATFORM_FORBIDDEN = "Only the Platform owner can manage server-wide announcements."
IMPORTANT_CONFLICT = "Another important announcement is already scheduled during this time."
WORKSPACE_LIMIT_DETAIL = (
    "This workspace already has 20 active or scheduled announcements. End or delete one first."
)
INVALID_CHANNEL_DETAIL = "One or more selected channels are not active in this workspace."
PLATFORM_CHANNELS_FORBIDDEN = "Channels can only be selected for workspace announcements."
WRITES_PER_HOUR = 20
BELL_TITLE_LIMIT = 140
BELL_BODY_LIMIT = 280
_write_lock = threading.Lock()


# --- Authorization (single place) ---


def require_workspace_announcement_reader(user: AuthenticatedUser, workspace_id: str) -> dict:
    """Any active member of this workspace may read its announcements."""
    return require_reviewer_or_above(user.supabase, workspace_id, user.id)


def require_workspace_announcement_writer(user: AuthenticatedUser, workspace_id: str) -> dict:
    """Only the workspace owner may create, edit, end, or delete workspace announcements."""
    return require_owner(user.supabase, workspace_id, user.id, WORKSPACE_WRITE_FORBIDDEN)


def require_workspace_announcement_confirmations_viewer(
    user: AuthenticatedUser, workspace_id: str
) -> dict:
    """Only the workspace owner may see names and timestamps of who confirmed."""
    return require_owner(user.supabase, workspace_id, user.id, WORKSPACE_CONFIRMATIONS_FORBIDDEN)


def require_platform_announcement_manager(user: AuthenticatedUser) -> None:
    """Only the Platform owner may manage server-wide announcements or view their counts."""
    if not platform_setup.is_platform_owner(user.id):
        raise HTTPException(status_code=403, detail=PLATFORM_FORBIDDEN)


def _can_read_scheduled_announcement(user: AuthenticatedUser, row: dict) -> bool:
    """Before starts_at, only the announcement's manager may read it."""
    workspace_id = row.get("workspace_id")
    if workspace_id is None:
        return platform_setup.is_platform_owner(user.id)
    return is_active_owner(user.supabase, workspace_id, user.id)


# --- Clock state & presentation ---


def _now() -> datetime:
    return datetime.now(UTC)


def _iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC).isoformat()


def _parse_dt(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def announcement_state(row: dict, now: datetime | None = None) -> str:
    current = now or _now()
    if row.get("ended_at") is not None:
        return "ended"
    if _parse_dt(row["ends_at"]) <= current:
        return "ended"
    if _parse_dt(row["starts_at"]) > current:
        return "scheduled"
    return "active"


def _latest_receipts_by_announcement(receipts: list[dict]) -> dict[str, dict]:
    latest: dict[str, dict] = {}
    for receipt in receipts:
        ann_id = receipt.get("announcement_id")
        if not ann_id:
            continue
        prev = latest.get(ann_id)
        if prev is None or int(receipt["announcement_version"]) > int(prev["announcement_version"]):
            latest[ann_id] = receipt
    return latest


def present_announcement(
    row: dict, latest_receipt: dict | None, now: datetime | None = None
) -> dict:
    current = now or _now()
    state = announcement_state(row, current)
    version = int(row["version"])
    receipt_version = int(latest_receipt["announcement_version"]) if latest_receipt else None
    matched = latest_receipt if receipt_version == version else None
    workspace_id = row.get("workspace_id")
    raw_author = row.get("created_by_name") or ""
    created_by_name = (
        sanitize_platform_author_name(raw_author)
        if workspace_id is None
        else sanitize_workspace_author_name(raw_author)
    )
    return {
        "id": row["id"],
        "scope": "platform" if workspace_id is None else "workspace",
        "workspaceId": workspace_id,
        "level": row["level"],
        "headline": row["headline"],
        "details": row.get("details") or "",
        "linkUrl": row.get("link_url"),
        "startsAt": row["starts_at"],
        "endsAt": row["ends_at"],
        "endedAt": row.get("ended_at"),
        "state": state,
        "version": version,
        "createdByName": created_by_name,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "acknowledgedVersion": int(matched["announcement_version"]) if matched else None,
        "acknowledgedAt": matched.get("acknowledged_at") if matched else None,
        "acknowledgedAction": matched.get("action") if matched else None,
        "needsAcknowledgement": state == "active" and matched is None,
        "channelIds": [str(cid) for cid in (row.get("channel_ids") or [])],
    }


def _author_display_name(admin: Any, user: AuthenticatedUser, *, scope: str) -> str:
    """Use the account's explicit display name, never falling back to an email prefix."""
    fallback = "Platform owner" if scope == "platform" else "Workspace owner"
    found = repo.get_profile_display_name(admin, user.id)
    if not found or has_disallowed_hidden_chars(found):
        return fallback
    cleaned = " ".join(found.split())
    if not cleaned:
        return fallback
    email_local = (user.email or "").split("@", 1)[0].strip().casefold()
    if email_local and cleaned.casefold() == email_local:
        return fallback
    if scope == "workspace":
        return sanitize_workspace_author_name(cleaned)
    return sanitize_platform_author_name(cleaned)


def _validate_workspace_channel_ids(
    admin: Any, workspace_id: str | None, channel_ids: list[str]
) -> list[str]:
    if not channel_ids:
        return []
    if workspace_id is None:
        raise HTTPException(status_code=422, detail=PLATFORM_CHANNELS_FORBIDDEN)
    active = repo.list_active_workspace_channel_ids(admin, workspace_id, channel_ids)
    if any(channel_id not in active for channel_id in channel_ids):
        raise HTTPException(status_code=422, detail=INVALID_CHANNEL_DETAIL)
    return channel_ids


def _write_scope_key(workspace_id: str | None) -> str:
    return "platform" if workspace_id is None else f"workspace:{workspace_id}"


def _reserve_write_slot(scope_key: str) -> float:
    with _write_lock:
        limiter = get_announcement_write_limiter()
        wait = limiter.retry_after(scope_key, WRITES_PER_HOUR)
        if wait is None:
            return limiter.record(scope_key)
    minutes = math.ceil(wait / 60)
    label = (
        "server-wide announcements"
        if scope_key == "platform"
        else "announcements in this workspace"
    )
    raise CodedError(
        429,
        "too_many_announcements",
        f"You reached the hourly limit for {label}. Try again in {minutes} "
        f"minute{'' if minutes == 1 else 's'}.",
        retry_after=wait,
    )


def _release_write_slot(scope_key: str, stamp: float | None) -> None:
    if stamp is not None:
        get_announcement_write_limiter().release(scope_key, stamp)


def _handle_db_error(error: APIError) -> None:
    if error.code == "23P01":
        raise CodedError(409, "important_announcement_conflict", IMPORTANT_CONFLICT) from error
    if error.code == "54000":
        raise CodedError(409, "announcement_limit_reached", WORKSPACE_LIMIT_DETAIL) from error
    if error.code == "23514":
        raise HTTPException(
            status_code=422, detail="Announcement details violate a rule."
        ) from error
    raise error


# --- Bell notifications (uses existing notify_many without touching services/notifications.py) ---


def format_bell_title(*, scope: str, level: str, actor_name: str, headline: str) -> str:
    clean_headline = " ".join(headline.split())
    if scope == "platform":
        clean_actor = sanitize_platform_author_name(actor_name)
        if clean_actor == "Platform owner":
            prefix = (
                "Important announcement from the platform owner: "
                if level == "important"
                else "Announcement from the platform owner: "
            )
        else:
            prefix = (
                f"Important announcement from {clean_actor}, platform owner: "
                if level == "important"
                else f"Announcement from {clean_actor}, platform owner: "
            )
    else:
        clean_actor = sanitize_workspace_author_name(actor_name)
        prefix = (
            f"Important announcement from {clean_actor}: "
            if level == "important"
            else f"Announcement from {clean_actor}: "
        )
    combined = f"{prefix}{clean_headline}"
    if len(combined) <= BELL_TITLE_LIMIT:
        return combined
    if len(prefix) >= BELL_TITLE_LIMIT - 4:
        short_prefix = "Important announcement: " if level == "important" else "Announcement: "
        combined = f"{short_prefix}{clean_headline}"
    if len(combined) <= BELL_TITLE_LIMIT:
        return combined
    return combined[: BELL_TITLE_LIMIT - 1].rstrip() + "…"


def format_bell_body(details: str) -> str | None:
    cleaned = " ".join(details.split())
    if not cleaned:
        return None
    if len(cleaned) <= BELL_BODY_LIMIT:
        return cleaned
    return cleaned[: BELL_BODY_LIMIT - 1].rstrip() + "…"


def _notify_announcement(
    row: dict,
    *,
    actor_id: str,
    now: datetime | None = None,
    raise_on_error: bool = False,
) -> int:
    """Deliver a bell notification for an active announcement version. Never fails the caller
    unless ``raise_on_error=True`` is requested by the recoverable scheduled dispatcher."""
    try:
        # Scheduled announcements stay silent until the scheduled job (B4) sends them at starts_at.
        if announcement_state(row, now) != "active":
            return 0
        admin = get_admin_client()
        workspace_id = row.get("workspace_id")
        scope = "platform" if workspace_id is None else "workspace"
        event_type = "app.announcement" if scope == "platform" else "workspace.announcement"
        title = format_bell_title(
            scope=scope,
            level=row["level"],
            actor_name=row.get("created_by_name") or "",
            headline=row["headline"],
        )
        body = format_bell_body(row.get("details") or "")
        dedupe_key = f"announcement:{row['id']}:{int(row['version'])}"
        data = {
            "title": title,
            "announcement_id": row["id"],
            "announcement_version": int(row["version"]),
            "level": row["level"],
        }

        if workspace_id is not None:
            event_id: str | None = None
            channel_ids = [str(cid) for cid in (row.get("channel_ids") or [])]
            if channel_ids:
                event_id = notifications.record_event(
                    "workspace.announcement",
                    workspace_id=workspace_id,
                    subject_type="announcement",
                    subject_id=row["id"],
                    actor_id=actor_id or None,
                    link=f"/{workspace_id}/settings?section=announcements",
                    data={
                        "announcement_id": row["id"],
                        "announcement_version": int(row["version"]),
                        "level": row["level"],
                    },
                    dedupe_key=dedupe_key,
                    raise_on_error=raise_on_error,
                )
            members = repo.list_active_member_rows(admin, workspace_id)
            user_ids = [member["user_id"] for member in members if member.get("user_id")]
            if raise_on_error:
                return len(
                    notifications.notify_many_written(
                        user_ids,
                        event_type,
                        data,
                        workspace_id=workspace_id,
                        actor_id=actor_id,
                        dedupe_key=dedupe_key,
                        title=title,
                        body=body,
                        event_id=event_id,
                        raise_on_error=True,
                    )
                )
            return notifications.notify_many(
                user_ids,
                event_type,
                data,
                workspace_id=workspace_id,
                actor_id=actor_id,
                dedupe_key=dedupe_key,
                title=title,
                body=body,
                event_id=event_id,
            )

        sent = 0
        event_id = notifications.record_event(
            "app.announcement",
            workspace_id=None,
            subject_type="announcement",
            subject_id=row["id"],
            actor_id=actor_id or None,
            link="/?settings=announcements",
            data={
                "announcement_id": row["id"],
                "announcement_version": int(row["version"]),
                "level": row["level"],
            },
            dedupe_key=dedupe_key,
            raise_on_error=raise_on_error,
        )
        after: str | None = None
        while True:
            batch = repo.list_platform_recipient_ids(admin, after=after, limit=1000)
            if not batch:
                return sent
            if raise_on_error:
                sent += len(
                    notifications.notify_many_written(
                        batch,
                        event_type,
                        data,
                        workspace_id=None,
                        actor_id=actor_id,
                        dedupe_key=dedupe_key,
                        title=title,
                        body=body,
                        event_id=event_id,
                        raise_on_error=True,
                    )
                )
            else:
                sent += notifications.notify_many(
                    batch,
                    event_type,
                    data,
                    workspace_id=None,
                    actor_id=actor_id,
                    dedupe_key=dedupe_key,
                    title=title,
                    body=body,
                    event_id=event_id,
                )
            after = batch[-1]
            if len(batch) < 1000:
                return sent
    except Exception:
        logger.exception("Announcement bell notification failed announcement_id=%s", row.get("id"))
        if raise_on_error:
            raise
        return 0


def _delete_bell_notifications(
    admin: Any, announcement_id: str, *, workspace_id: str | None
) -> None:
    try:
        repo.delete_announcement_notifications(admin, announcement_id, workspace_id=workspace_id)
    except Exception:
        logger.exception(
            "Announcement bell notification cleanup failed announcement_id=%s", announcement_id
        )


# --- Shared write helpers ---


def _build_create_values(
    admin: Any,
    user: AuthenticatedUser,
    payload: AnnouncementCreateInput,
    *,
    workspace_id: str | None,
) -> dict:
    now = _now()
    starts_at = payload.starts_at if payload.starts_at is not None else now
    try:
        validate_window(payload.level, starts_at, payload.ends_at)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if payload.ends_at <= now:
        raise HTTPException(status_code=422, detail="End time must be in the future.")
    scope = "platform" if workspace_id is None else "workspace"
    channel_ids = _validate_workspace_channel_ids(
        admin, workspace_id, [str(cid) for cid in (payload.channel_ids or [])]
    )
    return {
        "workspace_id": workspace_id,
        "level": payload.level,
        "headline": payload.headline,
        "details": payload.details,
        "link_url": payload.link_url,
        "starts_at": _iso(starts_at),
        "ends_at": _iso(payload.ends_at),
        "version": 1,
        "created_by": user.id,
        "created_by_name": _author_display_name(admin, user, scope=scope),
        "updated_by": user.id,
        "channel_ids": channel_ids,
    }


def _apply_update(
    admin: Any,
    user: AuthenticatedUser,
    existing: dict,
    payload: AnnouncementUpdateInput,
    *,
    workspace_id: str | None,
) -> dict:
    now = _now()
    previous_state = announcement_state(existing, now)
    if previous_state == "ended":
        raise CodedError(409, "announcement_ended", "Ended announcements cannot be edited.")

    fields = payload.model_fields_set
    level = payload.level if "level" in fields and payload.level is not None else existing["level"]
    headline = (
        payload.headline
        if "headline" in fields and payload.headline is not None
        else existing["headline"]
    )
    details = (
        payload.details
        if "details" in fields and payload.details is not None
        else (existing.get("details") or "")
    )
    link_url = payload.link_url if "link_url" in fields else existing.get("link_url")
    starts_at = (
        payload.starts_at
        if "starts_at" in fields and payload.starts_at is not None
        else _parse_dt(existing["starts_at"])
    )
    ends_at = (
        payload.ends_at
        if "ends_at" in fields and payload.ends_at is not None
        else _parse_dt(existing["ends_at"])
    )

    try:
        validate_window(level, starts_at, ends_at)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if "ends_at" in fields and ends_at <= now:
        raise HTTPException(
            status_code=422,
            detail="End time must be in the future. Use End now to end it.",
        )

    updates: dict[str, Any] = {}
    if level != existing["level"]:
        updates["level"] = level
    if headline != existing["headline"]:
        updates["headline"] = headline
    if details != (existing.get("details") or ""):
        updates["details"] = details
    if link_url != existing.get("link_url"):
        updates["link_url"] = link_url
    if starts_at != _parse_dt(existing["starts_at"]):
        updates["starts_at"] = _iso(starts_at)
    if ends_at != _parse_dt(existing["ends_at"]):
        updates["ends_at"] = _iso(ends_at)
    if "channel_ids" in fields:
        next_channels = _validate_workspace_channel_ids(
            admin, workspace_id, [str(cid) for cid in (payload.channel_ids or [])]
        )
        existing_channels = [str(cid) for cid in (existing.get("channel_ids") or [])]
        if next_channels != existing_channels:
            updates["channel_ids"] = next_channels
    promoted_to_important = existing["level"] != "important" and level == "important"
    reconfirm = payload.require_reconfirm or promoted_to_important
    if reconfirm:
        updates["version"] = int(existing["version"]) + 1

    if not updates:
        return existing

    if any(field in updates for field in ("headline", "details", "link_url", "version")):
        scope = "platform" if workspace_id is None else "workspace"
        updates["created_by"] = user.id
        updates["created_by_name"] = _author_display_name(admin, user, scope=scope)

    starts_at_became_active = (
        previous_state == "scheduled"
        and ends_at > now
        and starts_at <= now
        and existing.get("ended_at") is None
    )
    counts_toward_limit = reconfirm or starts_at_became_active
    scope_key = _write_scope_key(workspace_id)
    slot = _reserve_write_slot(scope_key) if counts_toward_limit else None

    expected_version = int(existing["version"])
    updates["updated_by"] = user.id
    updated: dict | None = None
    try:
        updated = repo.update_announcement(
            admin,
            existing["id"],
            updates,
            workspace_id=workspace_id,
            only_if_not_ended=True,
            expected_version=expected_version,
        )
    except APIError as error:
        _release_write_slot(scope_key, slot)
        _handle_db_error(error)
        raise  # pragma: no cover
    except Exception:
        _release_write_slot(scope_key, slot)
        raise

    if updated is None:
        _release_write_slot(scope_key, slot)
        refreshed = (
            repo.get_platform_announcement(admin, existing["id"])
            if workspace_id is None
            else repo.get_workspace_announcement(admin, workspace_id, existing["id"])
        )
        if refreshed is None:
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        if announcement_state(refreshed, _now()) == "ended":
            raise CodedError(409, "announcement_ended", "Ended announcements cannot be edited.")
        raise CodedError(
            409,
            "announcement_version_conflict",
            "This announcement was updated. Refresh and try again.",
        )
    became_active = previous_state == "scheduled" and announcement_state(updated, now) == "active"
    if reconfirm or became_active:
        _notify_announcement(updated, actor_id=user.id, now=now)
    return updated


def _end_now(
    admin: Any,
    user: AuthenticatedUser,
    existing: dict,
    *,
    workspace_id: str | None,
) -> dict:
    now = _now()
    if announcement_state(existing, now) == "ended":
        return existing
    updated = repo.update_announcement(
        admin,
        existing["id"],
        {"ended_at": _iso(now), "updated_by": user.id},
        workspace_id=workspace_id,
        only_if_not_ended=True,
    )
    if updated is not None:
        return updated
    refreshed = (
        repo.get_platform_announcement(admin, existing["id"])
        if workspace_id is None
        else repo.get_workspace_announcement(admin, workspace_id, existing["id"])
    )
    if refreshed is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return refreshed


# --- Workspace endpoints ---


def list_workspace_announcements(
    user: AuthenticatedUser,
    workspace_id: str,
    *,
    include_ended: bool = True,
    limit: int = 100,
) -> dict:
    member = require_workspace_announcement_reader(user, workspace_id)
    can_manage = member["role"] == OWNER
    now = _now()
    rows = repo.list_workspace_announcements(
        user.supabase,
        workspace_id,
        include_ended=include_ended,
        include_scheduled=can_manage,
        now_iso=_iso(now),
        limit=limit,
    )
    if not can_manage:
        rows = [row for row in rows if announcement_state(row, now) != "scheduled"]
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [row["id"] for row in rows])
    )
    return {
        "items": [present_announcement(row, receipts.get(row["id"]), now) for row in rows],
        "canManage": can_manage,
    }


def get_workspace_announcement(
    user: AuthenticatedUser, workspace_id: str, announcement_id: str
) -> dict:
    member = require_workspace_announcement_reader(user, workspace_id)
    now = _now()
    row = repo.get_workspace_announcement(user.supabase, workspace_id, announcement_id)
    if row is None or (announcement_state(row, now) == "scheduled" and member["role"] != OWNER):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [announcement_id])
    )
    return present_announcement(row, receipts.get(announcement_id), now)


def create_workspace_announcement(
    user: AuthenticatedUser, workspace_id: str, payload: AnnouncementCreateInput
) -> dict:
    require_workspace_announcement_writer(user, workspace_id)
    admin = get_admin_client()
    values = _build_create_values(admin, user, payload, workspace_id=workspace_id)
    scope_key = _write_scope_key(workspace_id)
    slot = _reserve_write_slot(scope_key)
    try:
        created = repo.insert_announcement(admin, values)
    except APIError as error:
        _release_write_slot(scope_key, slot)
        _handle_db_error(error)
        raise  # pragma: no cover
    except Exception:
        _release_write_slot(scope_key, slot)
        raise
    _notify_announcement(created, actor_id=user.id)
    return present_announcement(created, None, _now())


def update_workspace_announcement(
    user: AuthenticatedUser,
    workspace_id: str,
    announcement_id: str,
    payload: AnnouncementUpdateInput,
) -> dict:
    require_workspace_announcement_writer(user, workspace_id)
    admin = get_admin_client()
    existing = repo.get_workspace_announcement(admin, workspace_id, announcement_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    updated = _apply_update(admin, user, existing, payload, workspace_id=workspace_id)
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [announcement_id])
    )
    return present_announcement(updated, receipts.get(announcement_id), _now())


def end_workspace_announcement(
    user: AuthenticatedUser, workspace_id: str, announcement_id: str
) -> dict:
    require_workspace_announcement_writer(user, workspace_id)
    admin = get_admin_client()
    existing = repo.get_workspace_announcement(admin, workspace_id, announcement_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    ended = _end_now(admin, user, existing, workspace_id=workspace_id)
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [announcement_id])
    )
    return present_announcement(ended, receipts.get(announcement_id), _now())


def delete_workspace_announcement(
    user: AuthenticatedUser, workspace_id: str, announcement_id: str
) -> None:
    require_workspace_announcement_writer(user, workspace_id)
    admin = get_admin_client()
    deleted = repo.delete_announcement(admin, announcement_id, workspace_id=workspace_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    _delete_bell_notifications(admin, announcement_id, workspace_id=workspace_id)


def get_workspace_confirmations(
    user: AuthenticatedUser, workspace_id: str, announcement_id: str
) -> dict:
    require_workspace_announcement_confirmations_viewer(user, workspace_id)
    admin = get_admin_client()
    announcement = repo.get_workspace_announcement(admin, workspace_id, announcement_id)
    if announcement is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    version = int(announcement["version"])
    members = repo.list_active_member_rows(admin, workspace_id)
    receipts = {
        row["user_id"]: row
        for row in repo.list_receipts_for_version(admin, announcement_id, version)
        if row.get("user_id")
    }
    profile_names = repo.list_profile_names(
        admin, [m["user_id"] for m in members if m.get("user_id")]
    )

    confirmed: list[dict] = []
    unconfirmed: list[dict] = []
    for member in members:
        uid = member.get("user_id")
        if not uid:
            continue
        fallback = (member.get("display_name") or "").strip() or "Unnamed member"
        name = profile_names.get(uid) or fallback
        role = member.get("role") or "reviewer"
        receipt = receipts.get(uid)
        if receipt is not None:
            confirmed.append(
                {
                    "userId": uid,
                    "displayName": name,
                    "role": role,
                    "acknowledgedAt": receipt["acknowledged_at"],
                    "action": receipt["action"],
                }
            )
        else:
            unconfirmed.append({"userId": uid, "displayName": name, "role": role})

    confirmed.sort(
        key=lambda e: (e["acknowledgedAt"], e["displayName"].lower(), e["userId"]), reverse=True
    )
    unconfirmed.sort(key=lambda e: (e["displayName"].lower(), e["userId"]))

    return {
        "announcementId": announcement_id,
        "workspaceId": workspace_id,
        "version": version,
        "level": announcement["level"],
        "confirmedCount": len(confirmed),
        "totalMembers": len(confirmed) + len(unconfirmed),
        "confirmed": confirmed,
        "unconfirmed": unconfirmed,
    }


# --- Platform endpoints ---


def list_platform_announcements(
    user: AuthenticatedUser, *, include_ended: bool = True, limit: int = 100
) -> dict:
    require_platform_announcement_manager(user)
    admin = get_admin_client()
    now = _now()
    rows = repo.list_platform_announcements(
        admin, include_ended=include_ended, now_iso=_iso(now), limit=limit
    )
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [row["id"] for row in rows])
    )
    return {
        "items": [present_announcement(row, receipts.get(row["id"]), now) for row in rows],
        "canManage": True,
    }


def create_platform_announcement(user: AuthenticatedUser, payload: AnnouncementCreateInput) -> dict:
    require_platform_announcement_manager(user)
    admin = get_admin_client()
    values = _build_create_values(admin, user, payload, workspace_id=None)
    scope_key = _write_scope_key(None)
    slot = _reserve_write_slot(scope_key)
    try:
        created = repo.insert_announcement(admin, values)
    except APIError as error:
        _release_write_slot(scope_key, slot)
        _handle_db_error(error)
        raise  # pragma: no cover
    except Exception:
        _release_write_slot(scope_key, slot)
        raise
    _notify_announcement(created, actor_id=user.id)
    return present_announcement(created, None, _now())


def update_platform_announcement(
    user: AuthenticatedUser, announcement_id: str, payload: AnnouncementUpdateInput
) -> dict:
    require_platform_announcement_manager(user)
    admin = get_admin_client()
    existing = repo.get_platform_announcement(admin, announcement_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    updated = _apply_update(admin, user, existing, payload, workspace_id=None)
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [announcement_id])
    )
    return present_announcement(updated, receipts.get(announcement_id), _now())


def end_platform_announcement(user: AuthenticatedUser, announcement_id: str) -> dict:
    require_platform_announcement_manager(user)
    admin = get_admin_client()
    existing = repo.get_platform_announcement(admin, announcement_id)
    if existing is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    ended = _end_now(admin, user, existing, workspace_id=None)
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [announcement_id])
    )
    return present_announcement(ended, receipts.get(announcement_id), _now())


def delete_platform_announcement(user: AuthenticatedUser, announcement_id: str) -> None:
    require_platform_announcement_manager(user)
    admin = get_admin_client()
    deleted = repo.delete_announcement(admin, announcement_id, workspace_id=None)
    if not deleted:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    _delete_bell_notifications(admin, announcement_id, workspace_id=None)


def get_platform_confirmations(user: AuthenticatedUser, announcement_id: str) -> dict:
    """Aggregate numbers only for the Platform owner — never names, IDs, or timestamps."""
    require_platform_announcement_manager(user)
    admin = get_admin_client()
    announcement = repo.get_platform_announcement(admin, announcement_id)
    if announcement is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    version = int(announcement["version"])
    return {
        "announcementId": announcement_id,
        "version": version,
        "level": announcement["level"],
        "confirmedCount": repo.count_announcement_confirmations(admin, announcement_id, version),
        "totalUsers": repo.count_announcement_recipients(admin, None),
    }


# --- Signed-in person endpoints ---


def list_current_announcements(
    user: AuthenticatedUser, *, workspace_id: str | None = None, limit: int = 50
) -> dict:
    if workspace_id is not None:
        require_workspace_announcement_reader(user, workspace_id)
        workspace_ids = [workspace_id]
    else:
        workspace_ids = repo.list_user_active_workspace_ids(user.supabase, user.id)

    now = _now()
    bounded_limit = max(1, min(limit, 50))
    summaries = repo.list_active_announcement_summaries_for_user(
        user.supabase, workspace_ids=workspace_ids, now_iso=_iso(now)
    )
    # Platform owner's first, then Important before Normal, then newest start first.
    summaries.sort(
        key=lambda r: (
            0 if r.get("workspace_id") is None else 1,
            0 if r["level"] == "important" else 1,
            -_parse_dt(r["starts_at"]).timestamp(),
            r["id"],
        )
    )
    top_ids = [row["id"] for row in summaries[:bounded_limit]]
    rows_by_id = {row["id"]: row for row in repo.list_announcements_by_ids(user.supabase, top_ids)}
    rows = [rows_by_id[aid] for aid in top_ids if aid in rows_by_id]
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, top_ids)
    )
    return {"items": [present_announcement(row, receipts.get(row["id"]), now) for row in rows]}


def get_my_announcement(user: AuthenticatedUser, announcement_id: str) -> dict:
    now = _now()
    row = repo.get_visible_announcement(user.supabase, announcement_id)
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if announcement_state(row, now) == "scheduled" and not _can_read_scheduled_announcement(
        user, row
    ):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    receipts = _latest_receipts_by_announcement(
        repo.list_my_receipts(user.supabase, user.id, [announcement_id])
    )
    return present_announcement(row, receipts.get(announcement_id), now)


def acknowledge(user: AuthenticatedUser, announcement_id: str, version: int) -> dict:
    result = repo.acknowledge_announcement(get_admin_client(), announcement_id, user.id, version)
    outcome = result.get("result")
    if outcome in ("recorded", "already_recorded"):
        return {
            "announcementId": announcement_id,
            "version": int(result["version"]),
            "action": result["action"],
            "acknowledgedAt": result["acknowledged_at"],
            "alreadyAcknowledged": outcome == "already_recorded",
        }
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if outcome == "not_active":
        raise CodedError(
            409,
            "announcement_not_active",
            "This announcement is not active right now.",
        )
    if outcome == "version_conflict":
        raise CodedError(
            409,
            "announcement_version_conflict",
            "This announcement was updated. Read the latest version and confirm again.",
        )
    raise HTTPException(status_code=422, detail="Invalid announcement version.")


# Re-exported for convenience in unit tests.
__all__ = [
    "OWNER",
    "acknowledge",
    "announcement_state",
    "create_platform_announcement",
    "create_workspace_announcement",
    "delete_platform_announcement",
    "delete_workspace_announcement",
    "end_platform_announcement",
    "end_workspace_announcement",
    "format_bell_body",
    "format_bell_title",
    "get_my_announcement",
    "get_platform_confirmations",
    "get_workspace_announcement",
    "get_workspace_confirmations",
    "list_current_announcements",
    "list_platform_announcements",
    "list_workspace_announcements",
    "present_announcement",
    "require_platform_announcement_manager",
    "require_workspace_announcement_confirmations_viewer",
    "require_workspace_announcement_reader",
    "require_workspace_announcement_writer",
    "sanitize_platform_author_name",
    "sanitize_workspace_author_name",
    "update_platform_announcement",
    "update_workspace_announcement",
]
