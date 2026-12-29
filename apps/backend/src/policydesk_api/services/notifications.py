"""In-app notifications: reading and marking (for the signed-in user only), and the producers.

Producers call notify() / notify_workspace(); they never fail the caller's request: a problem is
logged and the call returns False. Reading goes through the caller's own client so row level
security applies; writing uses the service role.
"""

import base64
import binascii
import logging
import re
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import OWNER, require_owner, require_reviewer_or_above
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import notifications as repo
from policydesk_api.schemas.notifications import (
    MarkAllInput,
    MarkManyInput,
    MarkOneInput,
    NotificationPreferences,
    NotificationPreferencesInput,
    NotificationRulesInput,
)
from policydesk_api.services.notification_catalogue import (
    CATALOGUE,
    EVENT_ONLY_CATEGORIES,
    SAFE_DATA_KEYS,
    NotificationType,
    render,
)

logger = logging.getLogger("policydesk.notifications")

LINK_PATTERN = re.compile(r"^/([^/\\]|$)")
RETENTION_BATCH = 5000
NOT_FOUND = "Notification not found."


# --- reading ---


def list_notifications(
    user: AuthenticatedUser,
    *,
    limit: int,
    cursor: str | None,
    unread: bool,
    category: str | None,
    workspace_id: str | None,
) -> dict:
    after = _decode_cursor(cursor) if cursor else None
    rows = repo.list_page(
        user.supabase,
        user.id,
        limit=limit,
        after=after,
        unread=unread,
        category=category,
        workspace_id=workspace_id,
    )
    page = rows[:limit]
    next_cursor = _encode_cursor(page[-1]) if len(rows) > limit else None
    return {"items": [_present(row) for row in page], "nextCursor": next_cursor}


def unread_count(user: AuthenticatedUser) -> dict:
    return {
        "count": repo.unread_count(user.supabase, user.id),
        "newestAt": repo.newest_created_at(user.supabase, user.id),
    }


def mark_one(user: AuthenticatedUser, notification_id: str, payload: MarkOneInput) -> dict:
    row = repo.get_one(user.supabase, user.id, notification_id)
    if row is None:
        # Not found and not yours look the same, so ids cannot be probed.
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if bool(row["read_at"]) != payload.read:
        repo.set_read(user.supabase, user.id, notification_id, _now() if payload.read else None)
        row = repo.get_one(user.supabase, user.id, notification_id) or row
    return _present(row)


def mark_many(user: AuthenticatedUser, payload: MarkManyInput) -> dict:
    ids = [str(item) for item in payload.ids]
    updated = repo.set_read_many(user.supabase, user.id, ids, _now() if payload.read else None)
    return {"updated": updated}


def mark_all(user: AuthenticatedUser, payload: MarkAllInput) -> dict:
    updated = repo.mark_all_read(
        user.supabase,
        user.id,
        _now(),
        _stamp(payload.up_to),
        payload.category,
        str(payload.workspace_id) if payload.workspace_id else None,
    )
    return {"updated": updated}


WORKSPACE_RULE_TYPES = {
    event_type: kind
    for event_type, kind in CATALOGUE.items()
    if kind.category == "workspace" and not kind.personal
}


def get_preferences(user: AuthenticatedUser) -> NotificationPreferences:
    rows = repo.list_preferences(user.supabase, [user.id])
    row = rows[0] if rows else {}
    return NotificationPreferences(
        app=row.get("app_enabled", True), workspace=row.get("workspace_enabled", True)
    )


def put_preferences(
    user: AuthenticatedUser, payload: NotificationPreferencesInput
) -> NotificationPreferences:
    repo.upsert_preferences(
        get_admin_client(),
        {
            "user_id": user.id,
            "app_enabled": payload.app,
            "workspace_enabled": payload.workspace,
            "updated_at": _now(),
        },
    )
    return NotificationPreferences(app=payload.app, workspace=payload.workspace)


def get_workspace_rules(user: AuthenticatedUser, workspace_id: str) -> dict:
    member = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    return _workspace_rules(user, workspace_id, can_manage=member["role"] == OWNER)


def put_workspace_rules(
    user: AuthenticatedUser, workspace_id: str, payload: NotificationRulesInput
) -> dict:
    require_owner(
        user.supabase, workspace_id, user.id, "Only the workspace owner can manage rules."
    )
    rows = []
    seen = set()
    updated_at = _now()
    for rule in payload.rules:
        kind = WORKSPACE_RULE_TYPES.get(rule.type)
        if kind is None:
            raise HTTPException(422, "This notification type cannot be configured.")
        if rule.type in seen:
            raise HTTPException(422, "Each notification type may appear only once.")
        if rule.enabled and not rule.roles:
            raise HTTPException(422, "Choose at least one recipient role for an enabled rule.")
        if not set(rule.roles).issubset(kind.allowed_roles):
            raise HTTPException(
                422, "A role is outside the allowed roles for this notification type."
            )
        seen.add(rule.type)
        rows.append(
            {
                "workspace_id": workspace_id,
                "event_type": rule.type,
                "enabled": rule.enabled,
                "roles": [role for role in kind.allowed_roles if role in rule.roles],
                "updated_at": updated_at,
                "updated_by": user.id,
            }
        )
    # A save that changes nothing writes nothing, so the audit log records no change.
    current = _workspace_rules(user, workspace_id, can_manage=True)
    effective = {rule["type"]: (rule["enabled"], rule["roles"]) for rule in current["rules"]}
    if not any((row["enabled"], row["roles"]) != effective[row["event_type"]] for row in rows):
        return current
    repo.upsert_rules(get_admin_client(), rows)
    return _workspace_rules(user, workspace_id, can_manage=True)


def _workspace_rules(user: AuthenticatedUser, workspace_id: str, *, can_manage: bool) -> dict:
    saved = {row["event_type"]: row for row in repo.list_rules(user.supabase, workspace_id)}
    rules = []
    for event_type, kind in WORKSPACE_RULE_TYPES.items():
        row = saved.get(event_type, {})
        rules.append(
            {
                "type": event_type,
                "enabled": row.get("enabled", bool(kind.default_roles)),
                "roles": [
                    role
                    for role in kind.allowed_roles
                    if role in row.get("roles", kind.default_roles)
                ],
                "allowed_roles": kind.allowed_roles,
                "default_roles": kind.default_roles,
            }
        )
    return {"can_manage": can_manage, "rules": rules}


def _effective_roles(kind: NotificationType, row: dict) -> list[str]:
    selected = row.get("roles") or kind.default_roles
    return [role for role in kind.allowed_roles if role in selected]


# --- producing ---


def record_event(
    type: str,
    *,
    workspace_id: str | None = None,
    subject_type: str | None = None,
    subject_id: str | None = None,
    actor_id: str | None = None,
    link: str | None = None,
    data: dict[str, Any] | None = None,
    dedupe_key: str | None = None,
    cooldown_seconds: int | None = None,
    raise_on_error: bool = False,
) -> str | None:
    """Write one neutral event for bell and future channels (Slack, Discord, email).
    Returns the event id, or None if suppressed by cooldown/dedupe or failed. Never raises unless
    ``raise_on_error=True`` is requested by a recoverable background dispatcher."""
    try:
        kind = CATALOGUE.get(type)
        category = kind.category if kind is not None else EVENT_ONLY_CATEGORIES.get(type)
        if category is None:
            raise ValueError(f"unknown notification event type {type}")
        workspace = str(UUID(workspace_id)) if workspace_id else None
        actor = str(UUID(actor_id)) if actor_id else None
        if link is not None and not LINK_PATTERN.match(link):
            raise ValueError(f"link is not an app-relative path: {link!r}")
        return repo.record_event(
            get_admin_client(),
            event_type=type,
            category=category,
            workspace_id=workspace,
            subject_type=subject_type,
            subject_id=subject_id,
            actor_id=actor,
            link=link,
            data=_safe_data(data or {}),
            dedupe_key=dedupe_key,
            cooldown_seconds=cooldown_seconds,
        )
    except Exception:
        logger.exception("Notification event not written type=%s", type)
        if raise_on_error:
            raise
        return None


def notify_scan_blocked(repository_id: str, provider_run_id: int, run_attempt: int) -> bool:
    """Evaluate and emit a blocked-PR event and bell notification when eligible. Never raises."""
    try:
        claimed = repo.claim_scan_blocked_event(
            get_admin_client(), str(UUID(repository_id)), provider_run_id, run_attempt
        )
        if not claimed:
            return False
        workspace_id = str(claimed["workspace_id"])
        repo_id = str(claimed["repository_id"])
        mr_id = str(claimed["merge_request_id"]) if claimed.get("merge_request_id") else None
        scan_run_id = str(claimed["scan_run_id"])
        link = (
            f"/{workspace_id}/repositories/{repo_id}/{mr_id}"
            if mr_id
            else f"/{workspace_id}/repositories/{repo_id}/scans/{scan_run_id}"
        )
        data: dict[str, Any] = {
            "repository_id": repo_id,
            "repository": str(claimed.get("repository") or ""),
            "number": int(claimed["number"]),
            "scan_run_id": scan_run_id,
        }
        if mr_id:
            data["merge_request_id"] = mr_id
        notify_workspace(
            workspace_id,
            "workspace.scan_blocked",
            data=data,
            link=link,
            event_id=str(claimed["event_id"]),
            dedupe_key=f"scan-blocked:{repo_id}:{claimed['number']}:{scan_run_id}",
        )
        return True
    except Exception:
        logger.exception(
            "Blocked scan notification failed repository_id=%s run_id=%s attempt=%s",
            repository_id,
            provider_run_id,
            run_attempt,
        )
        return False


def notify_current_blocked_scan(repository_id: str, pr_number: int) -> bool:
    """Recheck a pull request's current trusted blocked scan after its PR head catches up.
    Never raises so a notification failure never breaks repository sync."""
    try:
        rows = (
            get_admin_client()
            .table("scan_runs")
            .select("provider_run_id,run_attempt")
            .eq("repository_id", str(UUID(repository_id)))
            .eq("pr_number", pr_number)
            .eq("status", "completed")
            .eq("authority", "trusted")
            .eq("is_current_trusted", True)
            .eq("verdict", "block")
            .order("completed_at", desc=True)
            .order("provider_run_id", desc=True)
            .order("run_attempt", desc=True)
            .limit(1)
            .execute()
            .data
            or []
        )
        if not rows:
            return False
        run = rows[0]
        return notify_scan_blocked(
            repository_id, int(run["provider_run_id"]), int(run["run_attempt"])
        )
    except Exception as error:
        logger.error(
            "Current blocked scan lookup failed repository_id=%s pr_number=%s error_type=%s",
            repository_id,
            pr_number,
            type(error).__name__,
        )
        return False


def notify(
    user_id: str,
    type: str,
    data: dict[str, Any] | None = None,
    *,
    workspace_id: str | None = None,
    actor_id: str | None = None,
    dedupe_key: str | None = None,
    title: str | None = None,
    body: str | None = None,
    link: str | None = None,
    event_id: str | None = None,
) -> bool:
    """Notify one user. True if a row was written; False if it was skipped (unknown type, bad
    input, duplicate) or failed. Never raises."""
    return (
        _write(
            [user_id],
            type,
            data or {},
            workspace_id,
            actor_id,
            dedupe_key,
            title=title,
            body=body,
            link_override=link,
            event_id=event_id,
        )
        > 0
    )


def notify_many(
    user_ids: list[str],
    type: str,
    data: dict[str, Any] | None = None,
    *,
    workspace_id: str | None = None,
    actor_id: str | None = None,
    dedupe_key: str | None = None,
    title: str | None = None,
    body: str | None = None,
    link: str | None = None,
    event_id: str | None = None,
) -> int:
    """Notify many users in one batched write. Never raises."""
    return _write(
        user_ids,
        type,
        data or {},
        workspace_id,
        actor_id,
        dedupe_key,
        title=title,
        body=body,
        link_override=link,
        event_id=event_id,
    )


def notify_many_written(
    user_ids: list[str],
    type: str,
    data: dict[str, Any] | None = None,
    *,
    workspace_id: str | None = None,
    actor_id: str | None = None,
    dedupe_key: str | None = None,
    title: str | None = None,
    body: str | None = None,
    link: str | None = None,
    event_id: str | None = None,
    raise_on_error: bool = False,
) -> list[str]:
    """Notify many users and return the user ids whose rows were actually written."""
    return _write_returning_users(
        user_ids,
        type,
        data or {},
        workspace_id,
        actor_id,
        dedupe_key,
        title=title,
        body=body,
        link_override=link,
        event_id=event_id,
        raise_on_error=raise_on_error,
    )


def notify_workspace(
    workspace_id: str,
    type: str,
    actor_id: str | None = None,
    data: dict[str, Any] | None = None,
    *,
    dedupe_key: str | None = None,
    exclude_user_ids: set[str] | None = None,
    link: str | None = None,
    event_id: str | None = None,
) -> int:
    """Notify eligible active members, excluding the actor and any personal recipients."""
    try:
        kind = WORKSPACE_RULE_TYPES.get(type)
        if kind is None:
            return 0
        admin = get_admin_client()
        rules = repo.list_rules(admin, workspace_id, type)
        rule = rules[0] if rules else {}
        if not rule.get("enabled", bool(kind.default_roles)):
            return 0
        roles = _effective_roles(kind, rule)
        if not roles:
            return 0
        members = (
            admin.table("workspace_memberships")
            .select("user_id")
            .eq("workspace_id", workspace_id)
            .eq("status", "active")
            .in_("role", roles)
            .execute()
            .data
            or []
        )
        excluded = (exclude_user_ids or set()) | {actor_id, None}
        recipients = [m["user_id"] for m in members if m["user_id"] not in excluded]
    except Exception:
        logger.exception(
            "Notification recipients failed type=%s workspace_id=%s", type, workspace_id
        )
        return 0
    return _write(
        recipients,
        type,
        data or {},
        workspace_id,
        actor_id,
        dedupe_key,
        link_override=link,
        event_id=event_id,
    )


def purge_for_removed_member(workspace_id: str, user_id: str) -> int:
    """Delete a former member's notifications that belong to that workspace. Their notifications
    from other workspaces, and about their account, stay."""
    try:
        return repo.delete_for_member(
            get_admin_client(), str(UUID(workspace_id)), str(UUID(user_id))
        )
    except Exception:
        logger.exception(
            "Notification cleanup failed workspace_id=%s user_id=%s", workspace_id, user_id
        )
        return 0


def member_removed(workspace_id: str, user_id: str, *, tell_them: bool = True) -> None:
    """Everything notifications need when a member stops being a member (removed or left)."""
    purge_for_removed_member(workspace_id, user_id)
    if not tell_them:
        return
    # Omit workspace_id so the notice survives membership cleanup.
    notify(user_id, "workspace.you_were_removed", {"workspace_name": workspace_name(workspace_id)})


def workspace_name(workspace_id: str) -> str:
    try:
        row = (
            get_admin_client()
            .table("workspaces")
            .select("name")
            .eq("id", workspace_id)
            .maybe_single()
            .execute()
        )
        name = ((row.data if row else None) or {}).get("name")
        return name if isinstance(name, str) and name else "the workspace"
    except Exception:
        logger.exception("Workspace name lookup failed workspace_id=%s", workspace_id)
        return "the workspace"


def purge_expired_events(batch_size: int = RETENTION_BATCH) -> int:
    """Retention: delete notification events older than 90 days, one batch at a time."""
    admin = get_admin_client()
    total = 0
    while True:
        removed = repo.purge_expired_events_batch(admin, batch_size)
        total += removed
        if removed < batch_size:
            return total


def purge_expired(batch_size: int = RETENTION_BATCH) -> int:
    """Retention: delete notifications and notification events older than 90 days."""
    admin = get_admin_client()
    total = 0
    while True:
        removed = repo.purge_expired_batch(admin, batch_size)
        total += removed
        if removed < batch_size:
            break
    return total + purge_expired_events(batch_size)


# --- helpers ---


def _write(
    user_ids: list[str],
    type: str,
    data: dict,
    workspace_id: str | None,
    actor_id: str | None,
    dedupe_key: str | None,
    *,
    title: str | None = None,
    body: str | None = None,
    link_override: str | None = None,
    event_id: str | None = None,
) -> int:
    return len(
        _write_returning_users(
            user_ids,
            type,
            data,
            workspace_id,
            actor_id,
            dedupe_key,
            title=title,
            body=body,
            link_override=link_override,
            event_id=event_id,
            raise_on_error=False,
        )
    )


def _write_returning_users(
    user_ids: list[str],
    type: str,
    data: dict,
    workspace_id: str | None,
    actor_id: str | None,
    dedupe_key: str | None,
    *,
    title: str | None = None,
    body: str | None = None,
    link_override: str | None = None,
    event_id: str | None = None,
    raise_on_error: bool = False,
) -> list[str]:
    try:
        kind = CATALOGUE.get(type)
        if kind is None:
            raise ValueError(f"unknown notification type {type}")
        if not user_ids:
            return []
        users = list(dict.fromkeys(str(UUID(user_id)) for user_id in user_ids))
        workspace = str(UUID(workspace_id)) if workspace_id else None
        actor = str(UUID(actor_id)) if actor_id else None
        default_title, default_body, default_link = render(
            kind, {**data, "workspace_id": workspace or ""}
        )
        rendered_title = default_title if title is None else " ".join(title.split())
        rendered_body = default_body if body is None else body
        link = default_link if link_override is None else link_override
        if link is not None and not LINK_PATTERN.match(link):
            raise ValueError(f"link is not an app-relative path: {link!r}")
        ev_id = str(UUID(event_id)) if event_id else None
        admin = get_admin_client()
        if kind.category in ("app", "workspace"):
            column = f"{kind.category}_enabled"
            muted = {
                row["user_id"] for row in repo.list_preferences(admin, users) if not row[column]
            }
            users = [user for user in users if user not in muted]
        if not users:
            return []
        rows = [
            {
                "user_id": user,
                "workspace_id": workspace,
                "category": kind.category,
                "type": type,
                "title": rendered_title,
                "body": rendered_body,
                "link": link,
                "actor_id": actor,
                "data": _safe_data(data),
                "dedupe_key": dedupe_key,
                "event_id": ev_id,
            }
            for user in users
        ]
        return repo.insert_rows_returning_users(admin, rows, dedupe=dedupe_key is not None)
    except Exception:
        logger.exception("Notification not written type=%s", type)
        if raise_on_error:
            raise
        return []


def _safe_data(data: dict) -> dict:
    """Only allowlisted plain scalars are stored; never nested payloads or private fields."""
    cleaned: dict[str, Any] = {}
    for key, value in data.items():
        if key not in SAFE_DATA_KEYS or not isinstance(value, str | int | float | bool):
            continue
        if key in ("name", "actor") and isinstance(value, str) and "@" in value:
            continue
        cleaned[key] = value
    return cleaned


def _present(row: dict) -> dict:
    workspace = row.get("workspaces")
    return {
        "id": row["id"],
        "category": row["category"],
        "type": row["type"],
        "title": row["title"],
        "body": row["body"],
        "link": row["link"],
        "data": row.get("data") or {},
        "workspace": {"id": workspace["id"], "name": workspace["name"]} if workspace else None,
        "createdAt": row["created_at"],
        "readAt": row["read_at"],
    }


def _now() -> str:
    return _stamp(datetime.now(UTC))


def _stamp(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _encode_cursor(row: dict) -> str:
    stamp = _stamp(datetime.fromisoformat(row["created_at"]))
    return base64.urlsafe_b64encode(f"{stamp}|{row['id']}".encode()).decode()


def _decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        stamp, row_id = base64.urlsafe_b64decode(cursor.encode()).decode().split("|")
        return _stamp(datetime.fromisoformat(stamp)), str(UUID(row_id))
    except (ValueError, binascii.Error, UnicodeDecodeError) as error:
        raise HTTPException(status_code=422, detail="Invalid cursor.") from error
