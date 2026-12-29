"""Data access for public.announcements and public.announcement_receipts.

Reads for signed-in users go through the caller's own (RLS-scoped) client. All writes and
platform-wide reads use the service-role client after explicit permission checks in the service.
"""

import logging
from typing import Any

from postgrest.types import CountMethod

from policydesk_api.repositories.pagination import fetch_all_rows_by_id

logger = logging.getLogger("policydesk.api.announcements")

COLUMNS = (
    "id,workspace_id,level,headline,details,link_url,starts_at,ends_at,ended_at,"
    "version,created_by,created_by_name,channel_ids,created_at,updated_at"
)
ID_BATCH_SIZE = 100


def list_workspace_announcements(
    client: Any,
    workspace_id: str,
    *,
    include_ended: bool,
    include_scheduled: bool = False,
    now_iso: str,
    limit: int,
) -> list[dict]:
    query = client.table("announcements").select(COLUMNS).eq("workspace_id", workspace_id)
    if not include_ended:
        query = query.is_("ended_at", "null").gt("ends_at", now_iso)
    if not include_scheduled:
        query = query.lte("starts_at", now_iso)
    return (
        query.order("starts_at", desc=True)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )


def list_platform_announcements(
    admin: Any, *, include_ended: bool, now_iso: str, limit: int
) -> list[dict]:
    query = admin.table("announcements").select(COLUMNS).is_("workspace_id", "null")
    if not include_ended:
        query = query.is_("ended_at", "null").gt("ends_at", now_iso)
    return (
        query.order("starts_at", desc=True)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )


SUMMARY_COLUMNS = "id,workspace_id,level,starts_at"


def list_active_announcement_summaries_for_user(
    client: Any, *, workspace_ids: list[str] | None, now_iso: str
) -> list[dict]:
    """Lightweight metadata for active announcements visible to the caller, paginated across batches."""
    rows: list[dict] = []
    rows.extend(
        fetch_all_rows_by_id(
            lambda: (
                client.table("announcements")
                .select(SUMMARY_COLUMNS)
                .is_("workspace_id", "null")
                .is_("ended_at", "null")
                .lte("starts_at", now_iso)
                .gt("ends_at", now_iso)
            )
        )
    )
    if workspace_ids:
        for offset in range(0, len(workspace_ids), ID_BATCH_SIZE):
            batch = workspace_ids[offset : offset + ID_BATCH_SIZE]
            rows.extend(
                fetch_all_rows_by_id(
                    lambda batch=batch: (
                        client.table("announcements")
                        .select(SUMMARY_COLUMNS)
                        .in_("workspace_id", batch)
                        .is_("ended_at", "null")
                        .lte("starts_at", now_iso)
                        .gt("ends_at", now_iso)
                    )
                )
            )
    return rows


def list_announcements_by_ids(client: Any, announcement_ids: list[str]) -> list[dict]:
    if not announcement_ids:
        return []
    rows: list[dict] = []
    unique_ids = sorted(set(announcement_ids))
    for offset in range(0, len(unique_ids), ID_BATCH_SIZE):
        batch = unique_ids[offset : offset + ID_BATCH_SIZE]
        rows.extend(
            client.table("announcements").select(COLUMNS).in_("id", batch).execute().data or []
        )
    return rows


def list_user_active_workspace_ids(client: Any, user_id: str) -> list[str]:
    rows = fetch_all_rows_by_id(
        lambda: (
            client.table("workspace_memberships")
            .select("id,workspace_id")
            .eq("user_id", user_id)
            .eq("status", "active")
        )
    )
    return [row["workspace_id"] for row in rows if row.get("workspace_id")]


def get_workspace_announcement(client: Any, workspace_id: str, announcement_id: str) -> dict | None:
    response = (
        client.table("announcements")
        .select(COLUMNS)
        .eq("id", announcement_id)
        .eq("workspace_id", workspace_id)
        .limit(1)
        .execute()
    )
    rows = response.data or []
    return rows[0] if rows else None


def get_platform_announcement(admin: Any, announcement_id: str) -> dict | None:
    response = (
        admin.table("announcements")
        .select(COLUMNS)
        .eq("id", announcement_id)
        .is_("workspace_id", "null")
        .limit(1)
        .execute()
    )
    rows = response.data or []
    return rows[0] if rows else None


def get_visible_announcement(client: Any, announcement_id: str) -> dict | None:
    response = (
        client.table("announcements").select(COLUMNS).eq("id", announcement_id).limit(1).execute()
    )
    rows = response.data or []
    return rows[0] if rows else None


def insert_announcement(admin: Any, values: dict) -> dict:
    response = admin.table("announcements").insert(values).execute()
    return (response.data or [{}])[0]


def update_announcement(
    admin: Any,
    announcement_id: str,
    values: dict,
    *,
    workspace_id: str | None,
    only_if_not_ended: bool = False,
    expected_version: int | None = None,
) -> dict | None:
    query = admin.table("announcements").update(values).eq("id", announcement_id)
    query = (
        query.is_("workspace_id", "null")
        if workspace_id is None
        else query.eq("workspace_id", workspace_id)
    )
    if only_if_not_ended:
        query = query.is_("ended_at", "null")
    if expected_version is not None:
        query = query.eq("version", expected_version)
    response = query.execute()
    rows = response.data or []
    return rows[0] if rows else None


def delete_announcement(admin: Any, announcement_id: str, *, workspace_id: str | None) -> bool:
    query = admin.table("announcements").delete(count=CountMethod.exact).eq("id", announcement_id)
    query = (
        query.is_("workspace_id", "null")
        if workspace_id is None
        else query.eq("workspace_id", workspace_id)
    )
    response = query.execute()
    return (response.count or 0) > 0


def list_my_receipts(client: Any, user_id: str, announcement_ids: list[str]) -> list[dict]:
    if not announcement_ids:
        return []
    rows: list[dict] = []
    unique_ids = sorted(set(announcement_ids))
    for offset in range(0, len(unique_ids), ID_BATCH_SIZE):
        batch = unique_ids[offset : offset + ID_BATCH_SIZE]
        rows.extend(
            fetch_all_rows_by_id(
                lambda batch=batch: (
                    client.table("announcement_receipts")
                    .select("id,announcement_id,announcement_version,action,acknowledged_at")
                    .eq("user_id", user_id)
                    .in_("announcement_id", batch)
                )
            )
        )
    return rows


def acknowledge_announcement(
    admin: Any, announcement_id: str, user_id: str, expected_version: int
) -> dict:
    response = admin.rpc(
        "acknowledge_announcement",
        {
            "p_announcement_id": announcement_id,
            "p_user_id": user_id,
            "p_expected_version": expected_version,
        },
    ).execute()
    return dict(response.data or {})


def list_receipts_for_version(admin: Any, announcement_id: str, version: int) -> list[dict]:
    return fetch_all_rows_by_id(
        lambda: (
            admin.table("announcement_receipts")
            .select("id,user_id,announcement_version,action,acknowledged_at")
            .eq("announcement_id", announcement_id)
            .eq("announcement_version", version)
        )
    )


def count_announcement_confirmations(admin: Any, announcement_id: str, version: int) -> int:
    response = (
        admin.table("announcement_receipts")
        .select("id", count=CountMethod.exact, head=True)
        .eq("announcement_id", announcement_id)
        .eq("announcement_version", version)
        .execute()
    )
    return response.count or 0


def count_announcement_recipients(admin: Any, workspace_id: str | None) -> int:
    response = admin.rpc(
        "count_announcement_recipients", {"p_workspace_id": workspace_id}
    ).execute()
    return int(response.data or 0)


def list_active_member_rows(admin: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows_by_id(
        lambda: (
            admin.table("workspace_memberships")
            .select("id,user_id,role,display_name")
            .eq("workspace_id", workspace_id)
            .eq("status", "active")
        )
    )


def list_profile_names(admin: Any, user_ids: list[str]) -> dict[str, str]:
    names: dict[str, str] = {}
    unique_ids = sorted({user_id for user_id in user_ids if user_id})
    for offset in range(0, len(unique_ids), ID_BATCH_SIZE):
        batch = unique_ids[offset : offset + ID_BATCH_SIZE]
        try:
            rows = (
                admin.table("profiles").select("id,display_name").in_("id", batch).execute().data
                or []
            )
        except Exception as error:
            logger.warning("Display name lookup skipped error_type=%s", type(error).__name__)
            break
        for row in rows:
            raw = row.get("display_name")
            cleaned = raw.strip() if isinstance(raw, str) else ""
            if row.get("id") and cleaned:
                names[row["id"]] = cleaned
    return names


def get_profile_display_name(admin: Any, user_id: str) -> str | None:
    try:
        response = (
            admin.table("profiles").select("display_name").eq("id", user_id).limit(1).execute()
        )
        rows = response.data or []
        raw = rows[0].get("display_name") if rows else None
        cleaned = raw.strip() if isinstance(raw, str) else ""
        return cleaned or None
    except Exception as error:
        logger.warning("Author display name lookup skipped error_type=%s", type(error).__name__)
        return None


def list_platform_recipient_ids(
    admin: Any, *, after: str | None = None, limit: int = 1000
) -> list[str]:
    response = admin.rpc(
        "list_platform_announcement_recipient_ids",
        {"p_after": after, "p_limit": limit},
    ).execute()
    return [str(item) for item in (response.data or []) if item]


def list_active_workspace_channel_ids(
    admin: Any, workspace_id: str, channel_ids: list[str]
) -> set[str]:
    if not channel_ids:
        return set()
    rows = (
        admin.table("notification_channels")
        .select("id")
        .eq("workspace_id", workspace_id)
        .eq("status", "active")
        .eq("paused", False)
        .in_("id", channel_ids)
        .execute()
        .data
        or []
    )
    return {str(row["id"]) for row in rows if row.get("id")}


def delete_announcement_notifications(
    admin: Any, announcement_id: str, *, workspace_id: str | None
) -> int:
    response = admin.rpc(
        "delete_announcement_notifications",
        {"p_announcement_id": announcement_id, "p_workspace_id": workspace_id},
    ).execute()
    return int(response.data or 0)
