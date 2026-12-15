"""Storage for the in-app GitHub App credentials and their one-time setup states. Service role only."""

from datetime import UTC, datetime
from typing import Any


def get_credentials_row(admin: Any) -> dict | None:
    response = (
        admin.table("github_app_credentials")
        .select("*")
        .eq("singleton", True)
        .maybe_single()
        .execute()
    )
    return response.data if response is not None else None


def save_credentials_row(admin: Any, values: dict) -> None:
    admin.table("github_app_credentials").upsert(
        {**values, "singleton": True}, on_conflict="singleton"
    ).execute()


def insert_setup_state(
    admin: Any, nonce: str, user_id: str, workspace_id: str, expires_at: datetime
) -> None:
    # Expired rows are of no use; clear them whenever a new one is written.
    admin.table("github_app_setup_states").delete().lt("expires_at", _now()).execute()
    admin.table("github_app_setup_states").insert(
        {
            "nonce": nonce,
            "user_id": user_id,
            "workspace_id": workspace_id,
            "expires_at": expires_at.isoformat(),
        }
    ).execute()


def consume_setup_state(admin: Any, nonce: str, user_id: str, workspace_id: str) -> bool:
    """Marks a state used. True only the first time, and only for the user and workspace it was issued to."""
    rows = (
        admin.table("github_app_setup_states")
        .update({"consumed_at": _now()})
        .eq("nonce", nonce)
        .eq("user_id", user_id)
        .eq("workspace_id", workspace_id)
        .is_("consumed_at", "null")
        .gt("expires_at", _now())
        .execute()
        .data
    )
    return bool(rows)


def _now() -> str:
    return datetime.now(UTC).isoformat()
