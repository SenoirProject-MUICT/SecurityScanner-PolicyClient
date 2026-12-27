from typing import cast

from policydesk_api.core.supabase import get_admin_client


def state() -> dict:
    query = get_admin_client().table("email_settings").select("active_service_id,generation")
    return cast(dict, query.single().execute().data)


def services() -> list[dict]:
    query = get_admin_client().table("email_services").select("*")
    return cast(list[dict], query.order("created_at").order("id").execute().data)


def service(service_id: str) -> dict | None:
    query = get_admin_client().table("email_services").select("*").eq("id", service_id)
    return next(iter(cast(list[dict], query.execute().data)), None)


def rpc(function: str, **params) -> dict:
    return cast(dict, get_admin_client().rpc(function, params).execute().data)
