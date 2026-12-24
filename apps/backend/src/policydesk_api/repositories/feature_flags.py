from typing import cast

from policydesk_api.core.supabase import get_admin_client


def list_overrides() -> list[dict]:
    result = (
        get_admin_client()
        .table("feature_flags")
        .select("key,enabled,updated_at")
        .execute()
        .data
    )
    return cast(list[dict], result or [])


def rpc(function: str, **params):
    return get_admin_client().rpc(function, params).execute().data
