from typing import cast

from policydesk_api.core.supabase import get_admin_client


def rpc(function: str, **params):
    return get_admin_client().rpc(function, params).execute().data


def rate_limits() -> dict:
    result = (
        get_admin_client()
        .table("platform_settings")
        .select("value,version")
        .eq("key", "rate_limits")
        .single()
        .execute()
        .data
    )

    return cast(dict, result)


def audit_rows(area: str, limit: int, before: int | None) -> list[dict]:
    table = get_admin_client().table("platform_audit_log")
    rows = table.select("id,at,actor_name,action,after,note").eq("area", area)
    if before is not None:
        rows = rows.lt("id", before)
    return cast(list[dict], rows.order("id", desc=True).limit(limit + 1).execute().data)


def insert_update_audit(
    *,
    actor_id: str | None,
    actor_name: str,
    action: str,
    after: dict,
) -> None:
    get_admin_client().table("platform_audit_log").insert(
        {
            "actor_id": actor_id,
            "actor_name": actor_name[:120],
            "area": "update",
            "action": action,
            "after": after,
        }
    ).execute()
