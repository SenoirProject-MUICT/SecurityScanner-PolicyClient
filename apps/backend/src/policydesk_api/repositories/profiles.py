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
