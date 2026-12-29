from typing import Any


def get_avatar_url(client: Any, user_id: str) -> str | None:
    response = (
        client.table("profiles").select("avatar_url").eq("id", user_id).maybe_single().execute()
    )
    # maybe_single() can return no response object at all when nothing matches.
    if response is None:
        return None
    return response.data.get("avatar_url")


def set_avatar_url(client: Any, user_id: str, avatar_url: str) -> None:
    client.table("profiles").upsert({"id": user_id, "avatar_url": avatar_url}).execute()


def clear_avatar_url(client: Any, user_id: str) -> None:
    # An update, not an upsert: deleting an avatar the user never had must not create a row.
    client.table("profiles").update({"avatar_url": None}).eq("id", user_id).execute()


def list_avatars(client: Any, after: str | None, limit: int) -> list[dict]:
    """One page of profiles with a picture, by id, starting behind `after`."""
    query = client.table("profiles").select("id,avatar_url").not_.is_("avatar_url", "null")
    if after:
        query = query.gt("id", after)
    return query.order("id").limit(limit).execute().data or []


def replace_avatar_url(client: Any, user_id: str, old: str, new: str) -> bool:
    """Change the picture only if it is still `old`. False when it has changed meanwhile."""
    query = client.table("profiles").update({"avatar_url": new})
    return bool(query.eq("id", user_id).eq("avatar_url", old).execute().data)


def get_account_settings(client: Any, user_id: str) -> dict:
    """The caller's read-state and preferences; empty when they have no profile row yet."""
    response = (
        client.table("profiles")
        .select("whats_new_read_version,checks_label,language")
        .eq("id", user_id)
        .maybe_single()
        .execute()
    )
    return (response.data if response is not None else None) or {}


def set_whats_new_read_version(client: Any, user_id: str, version: str) -> None:
    client.table("profiles").upsert({"id": user_id, "whats_new_read_version": version}).execute()


def set_checks_label(client: Any, user_id: str, label: str) -> None:
    client.table("profiles").upsert({"id": user_id, "checks_label": label}).execute()


def set_preferences(
    client: Any,
    user_id: str,
    *,
    checks_label: str | None = None,
    language: str | None = None,
) -> None:
    row: dict[str, Any] = {"id": user_id}
    if checks_label is not None:
        row["checks_label"] = checks_label
    if language is not None:
        row["language"] = language
    client.table("profiles").upsert(row).execute()
