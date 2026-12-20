from datetime import UTC, datetime
from typing import Any

from postgrest.exceptions import APIError

from policydesk_api.repositories.pagination import fetch_all_rows


def _apply_policy_filters(
    query: Any,
    workspace_id: str,
    *,
    status: str | None = None,
    as_of: str | None = None,
) -> Any:
    query = query.eq("workspace_id", workspace_id)
    if status is not None:
        query = query.eq("status", status)
    if status == "active" and as_of is not None:
        # Match client getPolicyLifecycle(): inclusive on both ends.
        query = query.or_(f"effective_from.is.null,effective_from.lte.{as_of}").or_(
            f"effective_until.is.null,effective_until.gte.{as_of}"
        )
    return query


def list_policy_rows(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policies")
            .select("*")
            .eq("workspace_id", workspace_id)
            .order("updated_at", desc=True)
            .order("id")
        )
    )


def list_policy_page(
    client: Any,
    workspace_id: str,
    *,
    status: str | None = None,
    as_of: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """Return one page of workspace policies and the total matching row count.

    When ``status == "active"`` and ``as_of`` (YYYY-MM-DD) is provided, scheduled
    (``effective_from > as_of``) and expired (``effective_until < as_of``) policies are
    excluded to match the client lifecycle rules. When ``offset`` is past the end of the
    result set, PostgREST responds with ``PGRST103`` (HTTP 416); return an empty page with
    the real total instead of failing.
    """
    query = _apply_policy_filters(
        client.table("policies").select("*", count="exact"),
        workspace_id,
        status=status,
        as_of=as_of,
    )
    try:
        response = (
            query.order("updated_at", desc=True)
            .order("id")
            .range(offset, offset + limit - 1)
            .execute()
        )
    except APIError as error:
        if error.code != "PGRST103":
            raise
        count_response = _apply_policy_filters(
            client.table("policies").select("id", count="exact", head=True),
            workspace_id,
            status=status,
            as_of=as_of,
        ).execute()
        return [], count_response.count or 0
    rows = response.data or []
    total = response.count if response.count is not None else len(rows)
    return rows, total


def get_policy_row(client: Any, policy_id: str, workspace_id: str) -> dict | None:
    return _maybe_data(
        client.table("policies")
        .select("*")
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )


def create_policy_row(client: Any, values: dict) -> dict:
    return client.table("policies").insert(values).select("*").single().execute().data


def transition_policy_row(
    client: Any,
    policy_id: str,
    workspace_id: str,
    from_statuses: list[str],
    version: int,
    values: dict,
) -> dict | None:
    """Apply a workflow change only if the policy is still in the reviewed state and version."""
    values["updated_at"] = datetime.now(UTC).isoformat()
    return _maybe_data(
        client.table("policies")
        .update(values)
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .in_("status", from_statuses)
        .eq("version", version)
        .select("*")
        .maybe_single()
        .execute()
    )


def delete_policy_row(client: Any, policy_id: str, workspace_id: str) -> bool:
    return bool(
        client.table("policies")
        .delete()
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .execute()
        .data
    )


def count_active_writers(admin: Any, workspace_id: str) -> int:
    """Active members who may approve policies: the owner and security admins."""
    return (
        admin.table("workspace_memberships")
        .select("id", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .in_("role", ("owner", "security_admin"))
        .eq("status", "active")
        .execute()
        .count
        or 0
    )


def list_activity_rows(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policy_activity")
            .select("*")
            .eq("workspace_id", workspace_id)
            .order("occurred_at", desc=True)
            .order("id")
        )
    )


def get_review_enabled(client: Any, workspace_id: str) -> bool:
    row = _maybe_data(
        client.table("workspaces")
        .select("policy_review_enabled")
        .eq("id", workspace_id)
        .maybe_single()
        .execute()
    )
    return bool(row and row["policy_review_enabled"])


def set_review_enabled(
    admin: Any, workspace_id: str, enabled: bool, actor_id: str, actor_name: str
) -> int:
    """Change the setting atomically; returns how many policies went back to draft."""
    return (
        admin.rpc(
            "set_workspace_policy_review",
            {
                "p_workspace_id": workspace_id,
                "p_enabled": enabled,
                "p_actor_id": actor_id,
                "p_actor_name": actor_name,
            },
        )
        .execute()
        .data
        or 0
    )


def count_policies_with_status(client: Any, workspace_id: str, status: str) -> int:
    return (
        client.table("policies")
        .select("id", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .eq("status", status)
        .execute()
        .count
        or 0
    )


def create_activity_row(
    client: Any,
    workspace_id: str,
    owner_id: str,
    policy_id: str,
    policy_name: str,
    activity_type: str,
) -> None:
    client.table("policy_activity").insert(
        {
            "workspace_id": workspace_id,
            "owner_id": owner_id,
            "policy_id": policy_id,
            "policy_name": policy_name,
            "activity_type": activity_type,
        }
    ).execute()


def list_approval_event_rows(client: Any, workspace_id: str, policy_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policy_approval_events")
            .select("*")
            .eq("workspace_id", workspace_id)
            .eq("policy_id", policy_id)
            .order("occurred_at", desc=True)
            .order("id")
        )
    )


def create_approval_event_row(admin: Any, values: dict) -> dict:
    return admin.table("policy_approval_events").insert(values).select("*").single().execute().data


def _maybe_data(response: Any) -> dict | None:
    # maybe_single() can return no response object at all when nothing matches.
    return response.data if response is not None else None
