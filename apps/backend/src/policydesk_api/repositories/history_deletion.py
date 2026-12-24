"""Deleting a repository's kept history. Every call runs with the caller's client."""

from typing import Any


def delete_history(client: Any, workspace_id: str, repository_id: str, name: str) -> dict:
    params = {"p_workspace_id": workspace_id, "p_repository_id": repository_id, "p_name": name}
    return client.rpc("delete_repository_history", params).execute().data


def find_deletion(
    client: Any,
    workspace_id: str,
    *,
    repository_id: str | None = None,
    review_id: str | None = None,
) -> dict | None:
    """The record of a delete, found by the deleted repository or by one of its reviews."""
    query = (
        client.table("repository_history_deletions")
        .select("repository_id,repository_name,deleted_by_name,deleted_at")
        .eq("workspace_id", workspace_id)
    )
    if repository_id:
        query = query.eq("repository_id", repository_id)
    else:
        query = query.contains("review_ids", [review_id])
    rows = query.limit(1).execute().data
    return rows[0] if rows else None
