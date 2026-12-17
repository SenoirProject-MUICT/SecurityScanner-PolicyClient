"""The one platform_setup row: who the Platform owner is, and the hash of the current setup code.

Only the service role can read or write it (RLS on, no policies, revoked from anon and authenticated).
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from policydesk_api.core.supabase import get_admin_client

TABLE = "platform_setup"
ClaimResult = Literal["claimed", "completed", "invalid"]


@dataclass(frozen=True)
class SetupRow:
    owner_id: str | None
    code_hash: str | None
    expires_at: datetime | None


def read() -> SetupRow:
    rows = (
        get_admin_client()
        .table(TABLE)
        .select("owner_id,setup_code_hash,setup_code_expires_at")
        .eq("singleton", True)
        .limit(1)
        .execute()
        .data
    )
    if not rows:
        # The migration inserts the row; without it nobody can claim, which fails closed.
        return SetupRow(None, None, None)
    row = rows[0]
    expires = row.get("setup_code_expires_at")
    return SetupRow(
        str(row["owner_id"]) if row.get("owner_id") else None,
        row.get("setup_code_hash"),
        datetime.fromisoformat(expires) if expires else None,
    )


def store_code(code_hash: str, expires_at: datetime, reset_owner: bool) -> bool:
    """Replace the setup code. Without `reset_owner` this only happens while nobody owns the
    platform; with it the owner is removed in the same statement. Returns whether a row changed."""
    values: dict = {
        "setup_code_hash": code_hash,
        "setup_code_expires_at": expires_at.isoformat(),
        "updated_at": datetime.now(UTC).isoformat(),
    }
    query = get_admin_client().table(TABLE)
    if reset_owner:
        values.update(owner_id=None, claimed_at=None)
        request = query.update(values).eq("singleton", True)
    else:
        request = query.update(values).eq("singleton", True).is_("owner_id", "null")
    return bool(request.execute().data)


def claim(user_id: str, code_hash: str) -> ClaimResult:
    """Atomic and one-time: see claim_platform_owner in the migration."""
    result = (
        get_admin_client()
        .rpc("claim_platform_owner", {"p_user_id": user_id, "p_code_hash": code_hash})
        .execute()
        .data
    )
    return result if result in ("claimed", "completed") else "invalid"


def accounts_exist() -> bool:
    """Whether anyone has an account on this install (the first-run wizard's first-tab rule)."""
    return bool(get_admin_client().auth.admin.list_users(page=1, per_page=1))
