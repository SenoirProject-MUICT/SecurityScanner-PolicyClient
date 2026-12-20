"""Access to the `api_keys` table. It has no policies for signed-in users, so only the API's
service role client can read or write it, and `key_hash` never leaves the server."""

from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows

# Everything except key_hash: the columns safe to return to the people who manage keys.
PUBLIC_COLUMNS = (
    "id,workspace_id,name,prefix,scopes,created_by,created_at,last_used_at,expires_at,revoked_at"
)


def insert_key(client: Any, row: dict) -> dict:
    return client.table("api_keys").insert(row).select(PUBLIC_COLUMNS).single().execute().data


def list_keys(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("api_keys")
            .select(PUBLIC_COLUMNS)
            .eq("workspace_id", workspace_id)
            .order("created_at", desc=True)
            .order("id")
        )
    )


def get_by_hash(client: Any, key_hash: str) -> dict | None:
    response = (
        client.table("api_keys")
        .select(f"{PUBLIC_COLUMNS},key_hash")
        .eq("key_hash", key_hash)
        .maybe_single()
        .execute()
    )
    return response.data if response is not None else None


def get_in_workspace(client: Any, workspace_id: str, key_id: str) -> dict | None:
    response = (
        client.table("api_keys")
        .select(PUBLIC_COLUMNS)
        .eq("workspace_id", workspace_id)
        .eq("id", key_id)
        .maybe_single()
        .execute()
    )
    return response.data if response is not None else None


def revoke(client: Any, workspace_id: str, key_id: str, now_iso: str) -> dict | None:
    """Stamp revoked_at once; a key that is already revoked keeps its first time."""
    client.table("api_keys").update({"revoked_at": now_iso}).eq("workspace_id", workspace_id).eq(
        "id", key_id
    ).is_("revoked_at", "null").execute()
    return get_in_workspace(client, workspace_id, key_id)


def touch_last_used(client: Any, key_id: str, now_iso: str) -> None:
    client.table("api_keys").update({"last_used_at": now_iso}).eq("id", key_id).execute()
