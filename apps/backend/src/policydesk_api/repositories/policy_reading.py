import logging
from datetime import UTC, datetime
from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows_by_id

logger = logging.getLogger("policydesk.api.policy_reading")
ID_BATCH_SIZE = 100


def list_my_confirmation_rows(client: Any, workspace_id: str, user_id: str) -> list[dict]:
    """Every read confirmation owned by ``user_id`` in ``workspace_id``."""
    return fetch_all_rows_by_id(
        lambda: (
            client.table("policy_read_confirmations")
            .select("id,policy_id,policy_version,confirmed_at")
            .eq("workspace_id", workspace_id)
            .eq("user_id", user_id)
        )
    )


def list_my_policy_confirmation_rows(
    client: Any, workspace_id: str, policy_id: str, user_id: str
) -> list[dict]:
    """Every read confirmation owned by ``user_id`` for one policy in ``workspace_id``."""
    return fetch_all_rows_by_id(
        lambda: (
            client.table("policy_read_confirmations")
            .select("id,policy_version,confirmed_at")
            .eq("workspace_id", workspace_id)
            .eq("policy_id", policy_id)
            .eq("user_id", user_id)
        )
    )


def list_policy_confirmation_rows(admin: Any, workspace_id: str, policy_id: str) -> list[dict]:
    """All read confirmations stored for one policy in ``workspace_id``."""
    return fetch_all_rows_by_id(
        lambda: (
            admin.table("policy_read_confirmations")
            .select("id,user_id,policy_version,confirmed_at")
            .eq("workspace_id", workspace_id)
            .eq("policy_id", policy_id)
        )
    )


def list_active_member_rows(admin: Any, workspace_id: str) -> list[dict]:
    """Active members in ``workspace_id``."""
    return fetch_all_rows_by_id(
        lambda: (
            admin.table("workspace_memberships")
            .select("id,user_id,role,display_name")
            .eq("workspace_id", workspace_id)
            .eq("status", "active")
        )
    )


def list_profile_names(admin: Any, user_ids: list[str]) -> dict[str, str]:
    """Current profile display names keyed by user id, fetched in bounded batches."""
    names: dict[str, str] = {}
    unique_ids = sorted({user_id for user_id in user_ids if user_id})
    for offset in range(0, len(unique_ids), ID_BATCH_SIZE):
        batch = unique_ids[offset : offset + ID_BATCH_SIZE]
        try:
            rows = (
                admin.table("profiles").select("id,display_name").in_("id", batch).execute().data
                or []
            )
        except Exception as error:
            logger.warning("Reader name lookup skipped error_type=%s", type(error).__name__)
            break
        for row in rows:
            raw_name = row.get("display_name")
            cleaned = raw_name.strip() if isinstance(raw_name, str) else ""
            if row.get("id") and cleaned:
                names[row["id"]] = cleaned
    return names


def set_read_confirmation_required(
    admin: Any, workspace_id: str, policy_id: str, required: bool
) -> dict | None:
    response = (
        admin.table("policies")
        .update(
            {
                "read_confirmation_required": required,
                "updated_at": datetime.now(UTC).isoformat(),
            }
        )
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .select("id,workspace_id,read_confirmation_required,read_confirmation_version")
        .maybe_single()
        .execute()
    )
    return response.data if response is not None else None


def confirm_policy_read(
    admin: Any, workspace_id: str, policy_id: str, user_id: str, expected_version: int
) -> dict:
    response = admin.rpc(
        "confirm_policy_read",
        {
            "p_workspace_id": workspace_id,
            "p_policy_id": policy_id,
            "p_user_id": user_id,
            "p_expected_version": expected_version,
        },
    ).execute()
    data = response.data
    return data if isinstance(data, dict) else {}
