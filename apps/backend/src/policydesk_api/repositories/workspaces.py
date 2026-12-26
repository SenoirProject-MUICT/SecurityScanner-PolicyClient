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


def set_banner_url(
    client: Any, workspace_id: str, banner_url: str, placeholder: str | None
) -> None:
    # One update: the audit log gets one entry, and the two never disagree.
    values = {"banner_url": banner_url, "banner_placeholder": placeholder}
    client.table("workspaces").update(values).eq("id", workspace_id).execute()


def clear_banner_url(client: Any, workspace_id: str) -> None:
    values = {"banner_url": None, "banner_placeholder": None}
    client.table("workspaces").update(values).eq("id", workspace_id).execute()
