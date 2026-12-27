from typing import cast

from policydesk_api.core.supabase import get_admin_client


def overview() -> dict:
    """The active pointer, generation and saved services, as they were at one moment."""
    return rpc("read_email_settings")


def service(service_id: str) -> dict | None:
    query = get_admin_client().table("email_services").select("*").eq("id", service_id)
    return next(iter(cast(list[dict], query.execute().data)), None)


def test(test_id: str) -> dict | None:
    query = get_admin_client().table("email_service_tests").select("*").eq("id", test_id)
    return next(iter(cast(list[dict], query.execute().data)), None)


def rpc(function: str, **params) -> dict:
    return cast(dict, get_admin_client().rpc(function, params).execute().data)
