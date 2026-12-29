from typing import Any


def get_banner_url(client: Any, workspace_id: str) -> str | None:
    response = (
        client.table("workspaces")
        .select("banner_url")
        .eq("id", workspace_id)
        .maybe_single()
        .execute()
    )
    # maybe_single() can return no response object at all when nothing matches.
    if response is None:
        return None
    return response.data.get("banner_url")


def get_banner(client: Any, workspace_id: str) -> dict:
    response = (
        client.table("workspaces")
        .select("banner_url,banner_placeholder")
        .eq("id", workspace_id)
        .maybe_single()
        .execute()
    )
    return (response.data if response is not None else None) or {}


def list_banners(client: Any, after: str | None, limit: int) -> list[dict]:
    """One page of workspaces with a banner, by id, starting behind `after`."""
    query = client.table("workspaces").select("id,banner_url").not_.is_("banner_url", "null")
    if after:
        query = query.gt("id", after)
    return query.order("id").limit(limit).execute().data or []


def replace_banner_url(
    client: Any, workspace_id: str, old: str, new: str, placeholder: str | None
) -> bool:
    """Change the banner only if it is still `old`. False when it has changed meanwhile."""
    values = {"banner_url": new, "banner_placeholder": placeholder}
    query = client.table("workspaces").update(values)
    return bool(query.eq("id", workspace_id).eq("banner_url", old).execute().data)


def set_banner_url(
    client: Any, workspace_id: str, banner_url: str, placeholder: str | None
) -> None:
    # One update: the audit log gets one entry, and the two never disagree.
    values = {"banner_url": banner_url, "banner_placeholder": placeholder}
    client.table("workspaces").update(values).eq("id", workspace_id).execute()


def clear_banner_url(client: Any, workspace_id: str) -> None:
    values = {"banner_url": None, "banner_placeholder": None}
    client.table("workspaces").update(values).eq("id", workspace_id).execute()


def is_active(client: Any, workspace_id: str) -> bool:
    """True only when the workspace exists and has not been soft-deleted or marked for purge."""
    result = client.rpc("is_workspace_active", {"p_workspace_id": workspace_id}).execute()
    return bool(result.data)


def filter_active_ids(client: Any, workspace_ids: list[str]) -> set[str]:
    """Return the subset of workspace IDs that are currently active."""
    unique = list(dict.fromkeys(workspace_ids))
    if not unique:
        return set()
    active: set[str] = set()
    for start in range(0, len(unique), 200):
        chunk = unique[start : start + 200]
        rows = (
            client.table("workspaces")
            .select("id")
            .in_("id", chunk)
            .eq("lifecycle_state", "active")
            .is_("deleted_at", "null")
            .execute()
            .data
            or []
        )
        active.update(row["id"] for row in rows)
    return active


def soft_delete(
    admin: Any,
    workspace_id: str,
    actor_id: str,
    *,
    expected_name: str | None = None,
    expected_revision: int | None = None,
) -> dict:
    return (
        admin.rpc(
            "soft_delete_workspace",
            {
                "p_workspace_id": workspace_id,
                "p_actor_id": actor_id,
                "p_expected_name": expected_name,
                "p_expected_revision": expected_revision,
            },
        )
        .execute()
        .data
    )


def list_deleted(
    admin: Any,
    actor_id: str,
    *,
    limit: int,
    cursor_deleted_at: str | None = None,
    cursor_id: str | None = None,
) -> list[dict]:
    return (
        admin.rpc(
            "list_deleted_workspaces",
            {
                "p_actor_id": actor_id,
                "p_limit": limit,
                "p_cursor_deleted_at": cursor_deleted_at,
                "p_cursor_id": cursor_id,
            },
        )
        .execute()
        .data
        or []
    )


def restore(
    admin: Any,
    workspace_id: str,
    actor_id: str,
    *,
    expected_revision: int | None = None,
    name: str | None = None,
) -> dict:
    return (
        admin.rpc(
            "restore_workspace",
            {
                "p_workspace_id": workspace_id,
                "p_actor_id": actor_id,
                "p_expected_revision": expected_revision,
                "p_name": name,
            },
        )
        .execute()
        .data
    )


def claim_due_purges(admin: Any, *, limit: int = 25, lease_seconds: int = 300) -> list[dict]:
    return (
        admin.rpc(
            "claim_due_workspace_purges",
            {"p_limit": limit, "p_lease_seconds": lease_seconds},
        )
        .execute()
        .data
        or []
    )


def purge_row(admin: Any, workspace_id: str, lease_token: str) -> dict:
    return (
        admin.rpc(
            "purge_workspace_row",
            {"p_workspace_id": workspace_id, "p_lease_token": lease_token},
        )
        .execute()
        .data
    )


def finish_purge(
    admin: Any, workspace_id: str, lease_token: str, *, error_type: str | None = None
) -> dict:
    return (
        admin.rpc(
            "finish_workspace_purge",
            {
                "p_workspace_id": workspace_id,
                "p_lease_token": lease_token,
                "p_error_type": error_type,
            },
        )
        .execute()
        .data
    )
