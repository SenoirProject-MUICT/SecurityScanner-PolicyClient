from typing import cast

from policydesk_api.core.supabase import get_admin_client


def read_state() -> dict:
    result = (
        get_admin_client()
        .table("platform_maintenance")
        .select("enabled,message,back_at,note,started_at,version")
        .eq("singleton", True)
        .single()
        .execute()
        .data
    )
    return cast(dict, result)


def rpc(function: str, **params):
    return get_admin_client().rpc(function, params).execute().data
