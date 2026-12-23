from datetime import UTC, datetime
from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows_by_id

PROVIDER = "github"


def get_connection_row(client: Any, connection_id: str | None, workspace_id: str) -> dict | None:
    # A disconnected repository has no connection, so whatever asks on its behalf gets none.
    if connection_id is None:
        return None
    return _maybe_data(
        client.table("repository_connections")
        .select("*")
        .eq("id", connection_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )


def get_connection_by_installation(admin: Any, installation_id: int) -> dict | None:
    return _maybe_data(
        admin.table("repository_connections")
        .select("*")
        .eq("provider", PROVIDER)
        .eq("installation_id", installation_id)
        .maybe_single()
        .execute()
    )


def list_installation_claims(admin: Any, installation_ids: list[int]) -> dict[int, str]:
    """Which workspace each of these installations is already linked to."""
    if not installation_ids:
        return {}
    rows = (
        admin.table("repository_connections")
        .select("installation_id,workspace_id")
        .eq("provider", PROVIDER)
        .in_("installation_id", installation_ids)
        .execute()
        .data
        or []
    )
    return {row["installation_id"]: row["workspace_id"] for row in rows}


def list_connection_rows(client: Any, workspace_id: str) -> list[dict]:
    return (
        client.table("repository_connections")
        .select("*")
        .eq("workspace_id", workspace_id)
        .order("created_at")
        .execute()
        .data
        or []
    )


def list_active_connection_rows(admin: Any) -> list[dict]:
    return (
        admin.table("repository_connections")
        .select("*")
        .eq("provider", PROVIDER)
        .eq("status", "active")
        .execute()
        .data
        or []
    )


def claim_connection(admin: Any, values: dict) -> dict:
    """Link an installation to a workspace, deciding and writing in one database transaction.

    The outcome is "linked" (with the row), "other_account" (with its login) or "claimed_elsewhere".
    """
    params = {f"p_{name}": value for name, value in values.items()}
    return admin.rpc("claim_repository_connection", params).execute().data


def update_connection_status(
    admin: Any, connection_id: str, workspace_id: str, status: str
) -> None:
    admin.table("repository_connections").update({"status": status, "updated_at": _now()}).eq(
        "id", connection_id
    ).eq("workspace_id", workspace_id).execute()


def update_connection_sync(
    admin: Any, connection_id: str, workspace_id: str, error: str | None
) -> None:
    values: dict = {"sync_error": error, "updated_at": _now()}
    if error is None:
        values["last_synced_at"] = _now()
    admin.table("repository_connections").update(values).eq("id", connection_id).eq(
        "workspace_id", workspace_id
    ).execute()


def delete_connection_row(admin: Any, connection_id: str, workspace_id: str) -> bool:
    return bool(
        admin.table("repository_connections")
        .delete()
        .eq("id", connection_id)
        .eq("workspace_id", workspace_id)
        .execute()
        .data
    )


def list_repository_rows(
    client: Any, workspace_id: str, connection_id: str | None = None
) -> list[dict]:
    query = client.table("repositories").select("*").eq("workspace_id", workspace_id)
    if connection_id:
        query = query.eq("connection_id", connection_id)
    return query.order("full_name").execute().data or []


def get_repository_by_provider_id(admin: Any, provider_repository_id: int) -> dict | None:
    """The connected row for a GitHub repository. Other workspaces may hold disconnected ones."""
    return _maybe_data(
        admin.table("repositories")
        .select("*")
        .eq("provider", PROVIDER)
        .eq("provider_repository_id", provider_repository_id)
        .not_.is_("connection_id", "null")
        .maybe_single()
        .execute()
    )


def get_repository_row(client: Any, repository_id: str, workspace_id: str) -> dict | None:
    return _maybe_data(
        client.table("repositories")
        .select("*")
        .eq("id", repository_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )


def upsert_repository_rows(admin: Any, rows: list[dict]) -> list[dict]:
    if not rows:
        return []
    rows = [dict(row, provider=PROVIDER, updated_at=_now()) for row in rows]
    return (
        admin.table("repositories")
        .upsert(rows, on_conflict="workspace_id,provider,provider_repository_id")
        .execute()
        .data
        or []
    )


def detach_repositories_except(
    admin: Any, connection_id: str, workspace_id: str, keep_provider_ids: list[int]
) -> list[dict]:
    """Disconnect what the installation no longer lists. The database keeps its scans and reviews."""
    query = (
        admin.table("repositories")
        .update({"connection_id": None})
        .eq("connection_id", connection_id)
        .eq("workspace_id", workspace_id)
    )
    if keep_provider_ids:
        query = query.not_.in_("provider_repository_id", keep_provider_ids)
    return query.execute().data or []


def detach_repositories_elsewhere(
    admin: Any, workspace_id: str, provider_ids: list[int]
) -> list[dict]:
    """Disconnect other workspaces' rows for repositories this installation now lists: they moved."""
    if not provider_ids:
        return []
    return (
        admin.table("repositories")
        .update({"connection_id": None})
        .eq("provider", PROVIDER)
        .in_("provider_repository_id", provider_ids)
        .neq("workspace_id", workspace_id)
        .not_.is_("connection_id", "null")
        .execute()
        .data
        or []
    )


def update_repository_row(admin: Any, repository_id: str, workspace_id: str, values: dict) -> None:
    admin.table("repositories").update(dict(values, updated_at=_now())).eq("id", repository_id).eq(
        "workspace_id", workspace_id
    ).execute()


def update_repository_rows(
    admin: Any, repository_ids: list[str], workspace_id: str, values: dict
) -> None:
    if repository_ids:
        admin.table("repositories").update(dict(values, updated_at=_now())).in_(
            "id", repository_ids
        ).eq("workspace_id", workspace_id).execute()


def delete_request_rows_for_repositories(
    admin: Any, repository_ids: list[str], workspace_id: str
) -> None:
    if repository_ids:
        admin.table("merge_requests").delete().in_("repository_id", repository_ids).eq(
            "workspace_id", workspace_id
        ).execute()


def list_open_request_repository_ids(client: Any, workspace_id: str) -> list[str]:
    rows = fetch_all_rows_by_id(
        lambda: (
            client.table("merge_requests")
            .select("id,repository_id")
            .eq("workspace_id", workspace_id)
            .eq("state", "open")
        )
    )
    return [row["repository_id"] for row in rows]


def list_open_request_rows(admin: Any, repository_id: str, workspace_id: str) -> list[dict]:
    return (
        admin.table("merge_requests")
        .select("provider_request_id,number")
        .eq("repository_id", repository_id)
        .eq("workspace_id", workspace_id)
        .eq("state", "open")
        .execute()
        .data
        or []
    )


def list_open_request_rows_at(
    admin: Any, repository_id: str, workspace_id: str, head_sha: str
) -> list[dict]:
    return (
        admin.table("merge_requests")
        .select("id,number")
        .eq("repository_id", repository_id)
        .eq("workspace_id", workspace_id)
        .eq("state", "open")
        .eq("head_sha", head_sha)
        .execute()
        .data
        or []
    )


def update_request_checks_state(
    admin: Any, request_id: str, workspace_id: str, checks_state: str | None
) -> None:
    admin.table("merge_requests").update({"checks_state": checks_state}).eq("id", request_id).eq(
        "workspace_id", workspace_id
    ).execute()


def upsert_request_row(admin: Any, values: dict) -> dict:
    values = dict(values, provider=PROVIDER, last_synced_at=_now())
    return (
        admin.table("merge_requests")
        .upsert(values, on_conflict="provider,repository_id,provider_request_id")
        .execute()
        .data[0]
    )


def replace_request_file_rows(
    admin: Any, merge_request_id: str, workspace_id: str, rows: list[dict]
) -> None:
    admin.rpc(
        "replace_merge_request_files",
        {
            "p_merge_request_id": merge_request_id,
            "p_workspace_id": workspace_id,
            "p_files": rows,
        },
    ).execute()


def list_review_request_rows(
    client: Any, workspace_id: str, repository_id: str | None, state: str | None
) -> list[dict]:
    def build_query() -> Any:
        query = (
            client.table("merge_requests")
            .select("*,repositories(full_name)")
            .eq("workspace_id", workspace_id)
        )
        if repository_id:
            query = query.eq("repository_id", repository_id)
        if state:
            query = query.eq("state", state)
        return query

    rows = fetch_all_rows_by_id(build_query)
    return sorted(rows, key=_updated_at, reverse=True)


def _updated_at(row: dict) -> datetime:
    return datetime.fromisoformat(row["provider_updated_at"])


def count_merged_request_rows(client: Any, workspace_id: str, connection_id: str) -> int:
    response = (
        client.table("merge_requests")
        .select("id,repositories!inner(is_linked,connection_id)", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .eq("state", "merged")
        .eq("repositories.is_linked", True)
        .eq("repositories.connection_id", connection_id)
        .execute()
    )
    return response.count or 0


def get_review_request_row(client: Any, request_id: str, workspace_id: str) -> dict | None:
    return _maybe_data(
        client.table("merge_requests")
        .select("*,repositories(full_name)")
        .eq("id", request_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )


def list_request_file_rows(client: Any, request_id: str, workspace_id: str) -> list[dict]:
    return (
        client.table("merge_request_files")
        .select("*")
        .eq("merge_request_id", request_id)
        .eq("workspace_id", workspace_id)
        .order("filename")
        .execute()
        .data
        or []
    )


def create_delivery_row(
    admin: Any, delivery_id: str, event: str, action: str | None
) -> dict | None:
    """Record a webhook delivery, or return None when this delivery ID was already received."""
    rows = (
        admin.table("provider_webhook_deliveries")
        .upsert(
            {"provider": PROVIDER, "delivery_id": delivery_id, "event": event, "action": action},
            on_conflict="provider,delivery_id",
            ignore_duplicates=True,
        )
        .execute()
        .data
    )
    return rows[0] if rows else None


def claim_failed_delivery_row(
    admin: Any, delivery_id: str, event: str, action: str | None
) -> dict | None:
    """Reclaim a previously failed delivery for retry; returns None if already pending or finished."""
    rows = (
        admin.table("provider_webhook_deliveries")
        .update(
            {
                "event": event,
                "action": action,
                "outcome": "pending",
                "error": None,
                "processed_at": None,
            }
        )
        .eq("provider", PROVIDER)
        .eq("delivery_id", delivery_id)
        .eq("outcome", "failed")
        .execute()
        .data
    )
    return rows[0] if rows else None


def finish_delivery_row(
    admin: Any, delivery_row_id: str, outcome: str, error: str | None = None
) -> None:
    admin.table("provider_webhook_deliveries").update(
        {"outcome": outcome, "error": error, "processed_at": _now()}
    ).eq("id", delivery_row_id).execute()


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _maybe_data(response: Any) -> dict | None:
    # maybe_single() can return no response object at all when nothing matches.
    return response.data if response is not None else None
