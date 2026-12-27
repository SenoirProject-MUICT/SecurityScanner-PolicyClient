"""Database reads for the Overview endpoints.

Counting RPCs run with service-only rights after the service checks active workspace membership
and role. Audit log reads run with the caller's own client so row-level security restricts them
to active owners and security admins.
"""

from datetime import date, datetime
from typing import Any

IMPORTANT_AUDIT_ACTIONS = (
    "github.connected",
    "github.disconnected",
    "github.repository_linked",
    "github.repository_unlinked",
    "github.suspended",
    "github.unsuspended",
    "repository.history_deleted",
    "scanner.trust_changed",
    "scanner.settings_changed",
    "api_key.created",
    "api_key.revoked",
    "member.role_changed",
    "member.removed",
    "member.disabled",
    "member.enabled",
    "member.ownership_transferred",
    "workspace.review_setting_changed",
    "workspace.self_approval_changed",
)


def get_workspace_created_at(admin: Any, workspace_id: str) -> str | None:
    response = (
        admin.table("workspaces")
        .select("created_at")
        .eq("id", workspace_id)
        .maybe_single()
        .execute()
    )
    if not response or not response.data:
        return None
    return response.data.get("created_at")


def fetch_overview_now(
    admin: Any,
    workspace_id: str,
    *,
    include_reviews: bool,
    include_admin_items: bool,
    include_invites: bool,
    today: date,
) -> dict | None:
    return (
        admin.rpc(
            "overview_now",
            {
                "p_workspace_id": workspace_id,
                "p_include_reviews": include_reviews,
                "p_include_admin_items": include_admin_items,
                "p_include_invites": include_invites,
                "p_today": today.isoformat(),
            },
        )
        .execute()
        .data
    )


def fetch_overview_dates(
    admin: Any,
    workspace_id: str,
    *,
    from_utc: datetime,
    to_utc: datetime,
    time_zone: str,
    unit: str,
    prev_from_utc: datetime | None,
    prev_to_utc: datetime | None,
) -> dict | None:
    return (
        admin.rpc(
            "overview_dates",
            {
                "p_workspace_id": workspace_id,
                "p_from": from_utc.isoformat(),
                "p_to": to_utc.isoformat(),
                "p_time_zone": time_zone,
                "p_unit": unit,
                "p_prev_from": prev_from_utc.isoformat() if prev_from_utc else None,
                "p_prev_to": prev_to_utc.isoformat() if prev_to_utc else None,
            },
        )
        .execute()
        .data
    )


def get_audit_started_at(user_db: Any, workspace_id: str) -> str | None:
    """Earliest audit log timestamp for this workspace, read under the caller's RLS."""
    marker = (
        user_db.table("workspace_audit_log")
        .select("occurred_at")
        .eq("workspace_id", workspace_id)
        .eq("action", "workspace.audit_started")
        .order("occurred_at")
        .order("id")
        .limit(1)
        .execute()
        .data
    )
    if marker:
        return marker[0]["occurred_at"]
    earliest = (
        user_db.table("workspace_audit_log")
        .select("occurred_at")
        .eq("workspace_id", workspace_id)
        .order("occurred_at")
        .order("id")
        .limit(1)
        .execute()
        .data
    )
    return earliest[0]["occurred_at"] if earliest else None


def list_important_audit_changes(
    user_db: Any,
    workspace_id: str,
    *,
    from_utc: datetime,
    to_utc: datetime,
    limit: int = 4,
) -> list[dict]:
    """Latest important workspace audit entries in [from_utc, to_utc), read under RLS."""
    rows = (
        user_db.table("workspace_audit_log")
        .select(
            "id,occurred_at,action,category,actor_name,target_type,target_id,target_label,details"
        )
        .eq("workspace_id", workspace_id)
        .gte("occurred_at", from_utc.isoformat())
        .lt("occurred_at", to_utc.isoformat())
        .in_("action", list(IMPORTANT_AUDIT_ACTIONS))
        .neq("outcome", "started")
        .order("occurred_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )
    return [{**row, "id": str(row["id"])} for row in rows]
