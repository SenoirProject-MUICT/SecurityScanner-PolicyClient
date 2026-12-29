from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from postgrest.exceptions import APIError

from policydesk_api.repositories import workspaces as workspaces_repo
from policydesk_api.repositories.pagination import fetch_all_rows, fetch_all_rows_by_id

PROVIDER = "github"
DEADLOCK_ATTEMPTS = 3


def _retrying_deadlocks(write: Callable[[], Any]) -> Any:
    """Run a write again when the database aborted it to break a deadlock.

    Storing a pull request copy and disconnecting its repository take the same two rows in opposite
    order. The loser's transaction is rolled back whole, so running it again is safe.
    """
    for attempt in range(1, DEADLOCK_ATTEMPTS + 1):
        try:
            return write()
        except APIError as error:
            if error.code != "40P01" or attempt == DEADLOCK_ATTEMPTS:
                raise


def is_connection_usable(connection: dict | None) -> bool:
    """True when the connection exists, is active, and is not paused after workspace restore."""
    return (
        bool(connection)
        and connection["status"] == "active"
        and connection.get("paused_at") is None
    )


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
    rows = (
        admin.table("repository_connections")
        .select("*")
        .eq("provider", PROVIDER)
        .eq("status", "active")
        .is_("paused_at", "null")
        .execute()
        .data
        or []
    )
    if not rows:
        return []
    active_ids = workspaces_repo.filter_active_ids(
        admin, [row["workspace_id"] for row in rows if row.get("workspace_id")]
    )
    return [row for row in rows if row.get("workspace_id") in active_ids]


def claim_connection(admin: Any, values: dict) -> dict:
    """Link an installation to a workspace, deciding and writing in one database transaction.

    The outcome is "linked" (with the row), "other_account" (with its login) or "claimed_elsewhere".
    """
    params = {f"p_{name}": value for name, value in values.items()}
    claim = admin.rpc("claim_repository_connection", params)
    return _retrying_deadlocks(claim.execute).data


def update_connection_status(
    admin: Any, connection_id: str, workspace_id: str, status: str
) -> None:
    admin.table("repository_connections").update({"status": status, "updated_at": _now()}).eq(
        "id", connection_id
    ).eq("workspace_id", workspace_id).execute()


def clear_connection_pause(
    admin: Any, connection_id: str, workspace_id: str, expected_paused_at: str
) -> None:
    """Clear the restore pause only if it still matches the timestamp observed at sync start."""
    admin.table("repository_connections").update({"paused_at": None, "updated_at": _now()}).eq(
        "id", connection_id
    ).eq("workspace_id", workspace_id).eq("paused_at", expected_paused_at).execute()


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
    delete = (
        admin.table("repository_connections")
        .delete()
        .eq("id", connection_id)
        .eq("workspace_id", workspace_id)
    )
    return bool(_retrying_deadlocks(delete.execute).data)


def list_repository_rows(
    client: Any, workspace_id: str, connection_id: str | None = None
) -> list[dict]:
    def build_query() -> Any:
        query = client.table("repositories").select("*").eq("workspace_id", workspace_id)
        if connection_id:
            query = query.eq("connection_id", connection_id)
        return query.order("full_name").order("id")

    # Disconnected repositories keep their rows, so a workspace can pass the API's row limit.
    return fetch_all_rows(build_query)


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


def mirror_connection_repositories(
    admin: Any,
    connection_id: str,
    workspace_id: str,
    rows: list[dict],
    detach_elsewhere: list[int] | None = None,
) -> dict:
    """Save what the installation lists and disconnect what left it, in one transaction.

    Returns the saved rows, the GitHub ids that were disconnected, and those "held" by another
    workspace, which are left there unless named in detach_elsewhere. Nothing changes if the
    connection is gone.
    """
    mirror = admin.rpc(
        "mirror_connection_repositories",
        {
            "p_connection_id": connection_id,
            "p_workspace_id": workspace_id,
            "p_repositories": rows,
            "p_detach_elsewhere": detach_elsewhere or [],
        },
    )
    return _retrying_deadlocks(mirror.execute).data


def update_repository_row(
    admin: Any,
    repository_id: str,
    workspace_id: str,
    values: dict,
    *,
    connection_id: str | None = None,
) -> None:
    """With connection_id, write only while the row still belongs to that connection."""
    query = (
        admin.table("repositories")
        .update(dict(values, updated_at=_now()))
        .eq("id", repository_id)
        .eq("workspace_id", workspace_id)
    )
    if connection_id is not None:
        query = query.eq("connection_id", connection_id)
    query.execute()


def update_repository_rows(
    admin: Any,
    repository_ids: list[str],
    workspace_id: str,
    values: dict,
    *,
    connection_id: str | None = None,
) -> None:
    """With connection_id, write only the rows that still belong to that connection."""
    if not repository_ids:
        return
    query = (
        admin.table("repositories")
        .update(dict(values, updated_at=_now()))
        .in_("id", repository_ids)
        .eq("workspace_id", workspace_id)
    )
    if connection_id is not None:
        query = query.eq("connection_id", connection_id)
    query.execute()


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
    upsert = admin.table("merge_requests").upsert(
        values, on_conflict="provider,repository_id,provider_request_id"
    )
    return _retrying_deadlocks(upsert.execute).data[0]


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
