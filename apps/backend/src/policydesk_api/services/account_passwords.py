"""Checks an account's current password in the database, without creating a session.

Auth checks it too when its "require current password" setting is on. It offers no way to read that
setting, so the API always checks for itself.
"""

from postgrest.exceptions import APIError

from policydesk_api.core import supabase
from policydesk_api.services.device_sessions import unavailable

# The function is not in this database yet, or the password holds a character Postgres cannot.
_CANNOT_ANSWER = frozenset({"PGRST202", "22P05"})


def current_password_matches(user_id: str, password: str) -> bool | None:
    """None: the database cannot answer, so the caller has Auth sign in to check instead."""
    try:
        result = (
            supabase.get_admin_client()
            .rpc("check_account_password", {"p_user": user_id, "p_password": password})
            .execute()
            .data
        )
    except APIError as exc:
        if exc.code in _CANNOT_ANSWER:
            return None
        raise unavailable() from exc
    except Exception as exc:
        raise unavailable() from exc
    return result if isinstance(result, bool) else None


def reset_pending(user_id: str) -> bool:
    """Whether a reset may still be writing this account's password."""
    try:
        result = (
            supabase.get_admin_client()
            .rpc("password_reset_pending", {"p_user": user_id})
            .execute()
            .data
        )
    except APIError as exc:
        if exc.code == "PGRST202":  # The function is not in this database yet.
            return False
        raise unavailable() from exc
    except Exception as exc:
        raise unavailable() from exc
    return result is True
