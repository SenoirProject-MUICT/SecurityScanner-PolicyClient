from typing import Any


def get_link_row(admin: Any, user_id: str) -> dict | None:
    response = (
        admin.table("github_user_links").select("*").eq("user_id", user_id).maybe_single().execute()
    )
    return response.data if response is not None else None


def upsert_link_row(admin: Any, values: dict) -> None:
    admin.table("github_user_links").upsert(values, on_conflict="user_id").execute()


def delete_link_row(admin: Any, user_id: str) -> None:
    admin.table("github_user_links").delete().eq("user_id", user_id).execute()
