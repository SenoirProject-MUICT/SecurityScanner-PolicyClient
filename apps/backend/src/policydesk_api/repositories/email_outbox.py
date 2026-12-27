"""The queue of emails waiting to be sent. The database holds the leases and the limits."""

from typing import cast

from policydesk_api.core.supabase import get_admin_client


def claim(lease_seconds: int) -> dict | None:
    """One email that is due, leased to the caller, or None."""
    query = get_admin_client().rpc("claim_email", {"p_lease_seconds": lease_seconds})
    return cast("dict | None", query.execute().data) or None


def finish(
    job_id: str,
    lease_token: str,
    outcome: str,
    code: str | None,
    delay_seconds: int,
    service_fault: bool,
) -> str:
    """Record an attempt. Answers the state the email is in now, or "lost" when the lease is."""
    query = get_admin_client().rpc(
        "finish_email",
        {
            "p_id": job_id,
            "p_token": lease_token,
            "p_outcome": outcome,
            "p_code": code,
            "p_delay_seconds": delay_seconds,
            "p_service_fault": service_fault,
        },
    )
    return cast(dict, query.execute().data)["result"]


def purge() -> None:
    get_admin_client().rpc("purge_emails", {}).execute()
