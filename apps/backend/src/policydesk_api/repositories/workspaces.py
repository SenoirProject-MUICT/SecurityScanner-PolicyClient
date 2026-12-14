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


def set_banner_url(client: Any, workspace_id: str, banner_url: str) -> None:
    client.table("workspaces").update({"banner_url": banner_url}).eq("id", workspace_id).execute()


def clear_banner_url(client: Any, workspace_id: str) -> None:
    client.table("workspaces").update({"banner_url": None}).eq("id", workspace_id).execute()
