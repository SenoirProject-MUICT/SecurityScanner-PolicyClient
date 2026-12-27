"""Who may create an account. The database rechecks the same rules inside Auth's transaction."""

import logging
from typing import Any

import httpx
from postgrest.exceptions import APIError

from policydesk_api.core.errors import CodedError
from policydesk_api.core.supabase import get_admin_client

logger = logging.getLogger("policydesk.api.admission")


def registration_open() -> bool:
    """Read live, never cached. A setting that cannot be read refuses the account."""
    return _call("registration_open", {}) is True


def reserve_setup(user_id: str, email: str, key: str, code_hash: str) -> None:
    """Let Auth create exactly this account as the first Platform owner, for two minutes."""
    _call(
        "reserve_setup_admission",
        {"p_user_id": user_id, "p_email": email, "p_key": key, "p_code_hash": code_hash},
    )


def _call(name: str, params: dict[str, Any]) -> Any:
    try:
        return get_admin_client().rpc(name, params).execute().data
    except (APIError, httpx.HTTPError, RuntimeError) as error:
        # Only the reason: a database error can quote the refused row, with the person's address.
        reason = getattr(error, "code", None) or type(error).__name__
        logger.warning("Admission call %s failed: %s", name, reason)
        raise CodedError(
            503, "temporarily_unavailable", "Zentra cannot create accounts right now. Try again."
        ) from error
