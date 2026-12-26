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
