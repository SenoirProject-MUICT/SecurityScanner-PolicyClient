"""GitHub rate-limit cooldowns per installation, shared by every API and cron process.

The store is best effort: if it cannot be reached, callers behave as if there were no cooldown
and GitHub's own response still stops them.
"""

import logging

from policydesk_api.core.supabase import get_admin_client

logger = logging.getLogger(__name__)


def remaining(installation_id: int) -> int:
    """Seconds left of a cooldown recorded by any process, or 0."""
    try:
        data = (
            get_admin_client()
            .rpc("github_cooldown_remaining", {"p_installation_id": installation_id})
            .execute()
            .data
        )
        return max(0, int(data))
    except RuntimeError:
        return 0  # Supabase is not configured.
    except Exception as error:
        logger.warning("Cooldown lookup failed error_type=%s", type(error).__name__)
        return 0


def start(installation_id: int, seconds: int) -> None:
    """Record that GitHub rate limited this installation. A longer cooldown is never shortened."""
    try:
        get_admin_client().rpc(
            "start_github_cooldown", {"p_installation_id": installation_id, "p_seconds": seconds}
        ).execute()
    except RuntimeError:
        return
    except Exception as error:
        logger.warning("Cooldown save failed error_type=%s", type(error).__name__)
