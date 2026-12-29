"""Data access for B4 Slack/Discord delivery queue and scheduled announcement dispatches."""

from __future__ import annotations

from typing import Any, cast


def enqueue_deliveries(admin: Any, limit: int = 200) -> int:
    response = admin.rpc("enqueue_channel_deliveries", {"p_limit": limit}).execute()
    return int(response.data or 0)


def claim_batch(admin: Any, lease_seconds: int) -> dict | None:
    response = admin.rpc(
        "claim_channel_delivery_batch", {"p_lease_seconds": lease_seconds}
    ).execute()
    return cast("dict | None", response.data) or None


def cancel_items(
    admin: Any,
    delivery_ids: list[str],
    lease_token: str,
    reason: str = "no_longer_relevant",
) -> int:
    if not delivery_ids:
        return 0
    response = admin.rpc(
        "cancel_channel_delivery_items",
        {
            "p_delivery_ids": delivery_ids,
            "p_lease_token": lease_token,
            "p_reason": reason,
        },
    ).execute()
    return int(response.data or 0)


def finish_batch(
    admin: Any,
    *,
    delivery_ids: list[str],
    channel_id: str,
    webhook_version: int,
    lease_token: str,
    outcome: str,
    error_code: str | None = None,
    error_detail: str | None = None,
    delay_seconds: int = 0,
    retry_after_seconds: int = 1,
) -> dict:
    response = admin.rpc(
        "finish_channel_delivery_batch",
        {
            "p_delivery_ids": delivery_ids,
            "p_channel_id": channel_id,
            "p_webhook_version": webhook_version,
            "p_lease_token": lease_token,
            "p_outcome": outcome,
            "p_error_code": error_code,
            "p_error_detail": error_detail,
            "p_delay_seconds": delay_seconds,
            "p_retry_after_seconds": retry_after_seconds,
        },
    ).execute()
    data = response.data
    return data if isinstance(data, dict) else {"result": "lost", "became_broken": False}


def get_delivery_target(admin: Any, channel_id: str, expected_webhook_version: int) -> dict | None:
    """Read current channel settings and ciphertext bound to the claimed webhook version."""
    response = admin.rpc(
        "get_channel_delivery_target",
        {
            "p_channel_id": channel_id,
            "p_expected_webhook_version": expected_webhook_version,
        },
    ).execute()
    return cast("dict | None", response.data) or None


def purge(admin: Any) -> None:
    admin.rpc("purge_channel_deliveries", {}).execute()


def list_due_announcements(admin: Any, now_iso: str, limit: int = 100) -> list[dict]:
    """Active announcements needing start-time dispatch (filtered before LIMIT in Postgres)."""
    response = admin.rpc(
        "list_due_announcements",
        {"p_now": now_iso, "p_limit": limit},
    ).execute()
    return list(response.data or [])


def claim_announcement_dispatch(
    admin: Any, announcement_id: str, version: int, lease_seconds: int = 300
) -> dict | None:
    response = admin.rpc(
        "claim_announcement_dispatch",
        {
            "p_announcement_id": announcement_id,
            "p_version": version,
            "p_lease_seconds": lease_seconds,
        },
    ).execute()
    return cast("dict | None", response.data) or None


def complete_announcement_dispatch(
    admin: Any, announcement_id: str, version: int, lease_token: str
) -> bool:
    response = admin.rpc(
        "complete_announcement_dispatch",
        {
            "p_announcement_id": announcement_id,
            "p_version": version,
            "p_lease_token": lease_token,
        },
    ).execute()
    return bool(response.data)


def release_announcement_dispatch(
    admin: Any, announcement_id: str, version: int, lease_token: str
) -> None:
    admin.rpc(
        "release_announcement_dispatch",
        {
            "p_announcement_id": announcement_id,
            "p_version": version,
            "p_lease_token": lease_token,
        },
    ).execute()


def list_overdue_reviews(admin: Any, cutoff_iso: str, limit: int = 200) -> list[dict]:
    response = admin.rpc(
        "list_overdue_scan_reviews",
        {"p_cutoff": cutoff_iso, "p_limit": limit},
    ).execute()
    return list(response.data or [])


def claim_overdue_review_reminder(admin: Any, review_id: str) -> str | None:
    """Atomically insert the neutral overdue event and the assignee's bell reminder together."""
    response = admin.rpc(
        "claim_overdue_scan_review_reminder",
        {"p_review_id": review_id},
    ).execute()
    return str(response.data) if response.data else None


def get_review_state(admin: Any, review_id: str) -> dict | None:
    rows = (
        admin.table("scan_reviews")
        .select("id,repository_id,pr_number,decision,superseded_at")
        .eq("id", review_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def get_repository_link_state(admin: Any, repository_id: str) -> dict | None:
    rows = (
        admin.table("repositories")
        .select("id,is_linked,connection_id")
        .eq("id", repository_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def get_pull_request_state(admin: Any, repository_id: str, pr_number: int) -> str | None:
    rows = (
        admin.table("merge_requests")
        .select("state")
        .eq("repository_id", repository_id)
        .eq("number", pr_number)
        .limit(1)
        .execute()
        .data
        or []
    )
    return str(rows[0]["state"]) if rows else None


def get_policy_state(admin: Any, policy_id: str) -> dict | None:
    rows = (
        admin.table("policies")
        .select("id,status,effective_until")
        .eq("id", policy_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def get_active_announcement(admin: Any, announcement_id: str) -> dict | None:
    rows = (
        admin.table("announcements")
        .select(
            "id,workspace_id,channel_ids,level,headline,details,"
            "starts_at,ends_at,ended_at,version,created_by_name"
        )
        .eq("id", announcement_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def list_workspace_owner_ids(admin: Any, workspace_id: str) -> list[str]:
    rows = (
        admin.table("workspace_memberships")
        .select("user_id")
        .eq("workspace_id", workspace_id)
        .eq("status", "active")
        .eq("role", "owner")
        .execute()
        .data
        or []
    )
    return [str(r["user_id"]) for r in rows if r.get("user_id")]
