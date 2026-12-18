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
