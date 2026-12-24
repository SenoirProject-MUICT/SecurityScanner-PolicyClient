"""Deleting a repository's kept history. Every call runs with the caller's client."""

from typing import Any


def delete_history(client: Any, workspace_id: str, repository_id: str, name: str) -> dict:
    params = {"p_workspace_id": workspace_id, "p_repository_id": repository_id, "p_name": name}
    return client.rpc("delete_repository_history", params).execute().data


def find_repository_deletion(client: Any, workspace_id: str, repository_id: str) -> dict | None:
    rows = (
        client.table("repository_history_deletions")
        .select("repository_name,deleted_by_name,deleted_at")
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repository_id)
        .limit(1)
        .execute()
        .data
    )
    return rows[0] if rows else None


def find_review_deletion(client: Any, workspace_id: str, review_id: str) -> dict | None:
    """Through a function: which reviews a record holds is not readable."""
    params = {"p_workspace_id": workspace_id, "p_review_id": review_id}
    return client.rpc("review_history_deletion", params).execute().data
