"""Data access for public.notifications.

Reads and read-state changes take the caller's own (RLS-scoped) client, and every query also
filters on user_id, so a mistake in one layer is caught by the other. Inserts and deletes take the
service-role client: users have no INSERT or DELETE grant on the table.
"""

from typing import Any

from postgrest.types import CountMethod, ReturnMethod

COLUMNS = (
    "id,category,type,title,body,link,data,workspace_id,created_at,read_at,workspaces(id,name)"
)


def list_page(
    client: Any,
    user_id: str,
    *,
    limit: int,
    after: tuple[str, str] | None,
    unread: bool,
    category: str | None,
    workspace_id: str | None,
) -> list[dict]:
    """limit + 1 rows, newest first, strictly after the (created_at, id) cursor."""
    query = client.table("notifications").select(COLUMNS).eq("user_id", user_id)
    if unread:
        query = query.is_("read_at", "null")
    if category:
        query = query.eq("category", category)
    if workspace_id:
        query = query.eq("workspace_id", workspace_id)
    if after:
        stamp, row_id = after
        query = query.or_(f"created_at.lt.{stamp},and(created_at.eq.{stamp},id.lt.{row_id})")
    response = (
        query.order("created_at", desc=True).order("id", desc=True).limit(limit + 1).execute()
    )
    return response.data or []


def unread_count(client: Any, user_id: str) -> int:
    response = (
        client.table("notifications")
        .select("id", count=CountMethod.exact, head=True)
        .eq("user_id", user_id)
        .is_("read_at", "null")
        .execute()
    )
    return response.count or 0


def newest_created_at(client: Any, user_id: str) -> str | None:
    response = (
        client.table("notifications")
        .select("created_at")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    rows = response.data or []
    return rows[0]["created_at"] if rows else None


def get_one(client: Any, user_id: str, notification_id: str) -> dict | None:
    response = (
        client.table("notifications")
        .select(COLUMNS)
        .eq("user_id", user_id)
        .eq("id", notification_id)
        .limit(1)
        .execute()
    )
    rows = response.data or []
    return rows[0] if rows else None


def set_read(client: Any, user_id: str, notification_id: str, read_at: str | None) -> None:
    (
        client.table("notifications")
        .update({"read_at": read_at}, returning=ReturnMethod.minimal)
        .eq("user_id", user_id)
        .eq("id", notification_id)
        .execute()
    )


def set_read_many(client: Any, user_id: str, ids: list[str], read_at: str | None) -> int:
    """Only rows whose state actually changes are touched and counted."""
    query = (
        client.table("notifications")
        .update({"read_at": read_at}, count=CountMethod.exact, returning=ReturnMethod.minimal)
        .eq("user_id", user_id)
        .in_("id", ids)
    )
    query = query.is_("read_at", "null") if read_at else query.not_.is_("read_at", "null")
    return query.execute().count or 0


def mark_all_read(
    client: Any,
    user_id: str,
    read_at: str,
    up_to: str,
    category: str | None,
    workspace_id: str | None,
) -> int:
    query = (
        client.table("notifications")
        .update({"read_at": read_at}, count=CountMethod.exact, returning=ReturnMethod.minimal)
        .eq("user_id", user_id)
        .is_("read_at", "null")
        .lte("created_at", up_to)
    )
    if category:
        query = query.eq("category", category)
    if workspace_id:
        query = query.eq("workspace_id", workspace_id)
    return query.execute().count or 0


# --- service role only ---


def insert_rows(admin: Any, rows: list[dict], dedupe: bool) -> int:
    """Insert rows; with dedupe, a (user_id, dedupe_key) that already exists is skipped.
    Returns how many rows were actually written."""
    return len(insert_rows_returning_users(admin, rows, dedupe=dedupe))


def insert_rows_returning_users(admin: Any, rows: list[dict], dedupe: bool) -> list[str]:
    """Insert rows and return the user_id of each row actually written."""
    if dedupe:
        response = (
            admin.table("notifications")
            .upsert(rows, on_conflict="user_id,dedupe_key", ignore_duplicates=True)
            .execute()
        )
    else:
        response = admin.table("notifications").insert(rows).execute()
    return [row["user_id"] for row in (response.data or []) if row.get("user_id")]


def delete_for_member(admin: Any, workspace_id: str, user_id: str) -> int:
    response = (
        admin.table("notifications")
        .delete(count=CountMethod.exact)
        .eq("workspace_id", workspace_id)
        .eq("user_id", user_id)
        .execute()
    )
    return response.count or 0


def purge_expired_batch(admin: Any, batch_size: int) -> int:
    response = admin.rpc("purge_expired_notifications", {"batch_size": batch_size}).execute()
    return int(response.data or 0)


def purge_expired_events_batch(admin: Any, batch_size: int) -> int:
    response = admin.rpc("purge_expired_notification_events", {"batch_size": batch_size}).execute()
    return int(response.data or 0)


def list_preferences(client: Any, user_ids: list[str]) -> list[dict]:
    rows = []
    batch_size = 100  # Bound the URL length of PostgREST's IN filter.
    for offset in range(0, len(user_ids), batch_size):
        rows.extend(
            client.table("user_notification_preferences")
            .select("user_id,app_enabled,workspace_enabled")
            .in_("user_id", user_ids[offset : offset + batch_size])
            .execute()
            .data
            or []
        )
    return rows


def upsert_preferences(admin: Any, row: dict) -> None:
    admin.table("user_notification_preferences").upsert(row, on_conflict="user_id").execute()


def list_rules(client: Any, workspace_id: str, event_type: str | None = None) -> list[dict]:
    query = (
        client.table("workspace_notification_rules")
        .select("event_type,enabled,roles")
        .eq("workspace_id", workspace_id)
    )
    if event_type is not None:
        query = query.eq("event_type", event_type)
    return query.execute().data or []


def upsert_rules(admin: Any, rows: list[dict]) -> None:
    admin.table("workspace_notification_rules").upsert(
        rows, on_conflict="workspace_id,event_type"
    ).execute()


def record_event(
    admin: Any,
    *,
    event_type: str,
    category: str,
    workspace_id: str | None = None,
    subject_type: str | None = None,
    subject_id: str | None = None,
    actor_id: str | None = None,
    link: str | None = None,
    data: dict[str, Any] | None = None,
    dedupe_key: str | None = None,
    cooldown_seconds: int | None = None,
) -> str | None:
    """Atomically write one neutral event row and return its id, or None if suppressed."""
    response = admin.rpc(
        "record_notification_event",
        {
            "p_type": event_type,
            "p_category": category,
            "p_workspace_id": workspace_id,
            "p_subject_type": subject_type,
            "p_subject_id": subject_id,
            "p_actor_id": actor_id,
            "p_link": link,
            "p_data": data or {},
            "p_dedupe_key": dedupe_key,
            "p_cooldown_seconds": cooldown_seconds,
        },
    ).execute()
    return str(response.data) if response.data else None


def claim_scan_blocked_event(
    admin: Any, repository_id: str, provider_run_id: int, run_attempt: int
) -> dict[str, Any] | None:
    """Claim a neutral blocked-PR event if the scan satisfies all notification rules."""
    response = admin.rpc(
        "claim_scan_blocked_event",
        {
            "p_repository_id": repository_id,
            "p_provider_run_id": provider_run_id,
            "p_run_attempt": run_attempt,
        },
    ).execute()
    rows = response.data or []
    return rows[0] if rows else None
