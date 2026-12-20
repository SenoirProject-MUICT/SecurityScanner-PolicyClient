"""Current workspace role and display name for policy authors.

Row security limits a user token to reading only its own ``workspace_memberships`` row and
its own ``profiles`` row, so these lookups use the service client. They return only the
current active role in the given workspace and the current display name for active members.
Former authors (no active membership in that workspace) keep the stored policy name and get
``createdByRole: None`` without reading their profile row.
"""

import logging
from typing import Any

from policydesk_api.core.permissions import ROLES

logger = logging.getLogger("policydesk.api.creators")
ID_BATCH_SIZE = 100  # Bound the URL length and stay below PostgREST's 1,000-row cap.


def _chunked(values: list[str], size: int = ID_BATCH_SIZE):
    for offset in range(0, len(values), size):
        yield values[offset : offset + size]


def add_creator_details(
    admin: Any,
    workspace_id: str,
    rows: list[dict],
    *,
    id_key: str = "ownerId",
    fallback_name_key: str = "createdBy",
) -> list[dict]:
    """Sets ``createdByRole`` and ``createdByName`` on each row using batched lookups."""
    if not rows:
        return rows

    ids = sorted({row.get(id_key) for row in rows if row.get(id_key)})
    roles_by_user: dict[str, str] = {}
    for batch in _chunked(ids):
        membership_rows = (
            admin.table("workspace_memberships")
            .select("user_id,role")
            .eq("workspace_id", workspace_id)
            .eq("status", "active")
            .in_("user_id", batch)
            .execute()
            .data
            or []
        )
        for row in membership_rows:
            if row.get("user_id") and row.get("role") in ROLES:
                roles_by_user[row["user_id"]] = row["role"]

    names_by_user: dict[str, str] = {}
    active_ids = sorted(roles_by_user)
    if active_ids:
        for batch in _chunked(active_ids):
            try:
                profile_rows = (
                    admin.table("profiles")
                    .select("id,display_name")
                    .in_("id", batch)
                    .execute()
                    .data
                    or []
                )
            except Exception as error:
                # A database without the display_name column yet, or a brief outage, falls back
                # to the stored policy name rather than breaking the list.
                logger.warning("Creator name lookup skipped error_type=%s", type(error).__name__)
                break
            for row in profile_rows:
                raw_name = row.get("display_name")
                cleaned = raw_name.strip() if isinstance(raw_name, str) else ""
                if row.get("id") and cleaned:
                    names_by_user[row["id"]] = cleaned

    for row in rows:
        owner_id = row.get(id_key) or ""
        role = roles_by_user.get(owner_id)
        fallback_name = row.get(fallback_name_key) or ""
        row["createdByRole"] = role
        row["createdByName"] = (
            names_by_user.get(owner_id) or fallback_name if role is not None else fallback_name
        )
    return rows
