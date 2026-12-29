"""Data access for public.notification_channels and server-only notification_channel_secrets.

Safe metadata reads go through the caller's RLS-scoped client. Secrets and all writes use the
service-role client after explicit owner checks in the service.
"""

from __future__ import annotations

from typing import Any

from postgrest.exceptions import APIError

COLUMNS = (
    "id,workspace_id,provider,label,webhook_hint,status,paused,hide_names,enabled_events,"
    "last_test_at,last_test_status,last_test_error,"
    "last_delivery_at,last_delivery_status,last_delivery_error,"
    "broken_reason,broken_at,webhook_version,revision,created_by,updated_by,created_at,updated_at"
)


class ChannelLimitError(Exception):
    """The workspace already has the maximum number of channels."""


class RevisionConflictError(Exception):
    """The channel was updated by someone else."""


def list_channels(client: Any, workspace_id: str) -> list[dict]:
    return (
        client.table("notification_channels")
        .select(COLUMNS)
        .eq("workspace_id", workspace_id)
        .order("created_at", desc=False)
        .order("id", desc=False)
        .execute()
        .data
        or []
    )


def get_channel(client: Any, workspace_id: str, channel_id: str) -> dict | None:
    rows = (
        client.table("notification_channels")
        .select(COLUMNS)
        .eq("workspace_id", workspace_id)
        .eq("id", channel_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def get_workspace_name(client: Any, workspace_id: str) -> str | None:
    rows = (
        client.table("workspaces").select("name").eq("id", workspace_id).limit(1).execute().data
        or []
    )
    return rows[0]["name"] if rows else None


def get_secret(admin: Any, channel_id: str) -> dict | None:
    rows = (
        admin.table("notification_channel_secrets")
        .select("channel_id,webhook_url_ciphertext,key_version,secret_rotated_at")
        .eq("channel_id", channel_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def create_channel(
    admin: Any,
    *,
    workspace_id: str,
    provider: str,
    label: str,
    webhook_hint: str,
    webhook_url_ciphertext: str,
    key_version: int,
    hide_names: bool,
    enabled_events: list[str],
    last_test_at: str,
    actor_id: str,
) -> dict:
    try:
        result = admin.rpc(
            "create_notification_channel",
            {
                "p_workspace_id": workspace_id,
                "p_provider": provider,
                "p_label": label,
                "p_webhook_hint": webhook_hint,
                "p_webhook_url_ciphertext": webhook_url_ciphertext,
                "p_key_version": key_version,
                "p_hide_names": hide_names,
                "p_enabled_events": enabled_events,
                "p_last_test_at": last_test_at,
                "p_actor_id": actor_id,
            },
        ).execute()
    except APIError as exc:
        if exc.code == "54000":
            raise ChannelLimitError() from None
        raise
    data = result.data
    if isinstance(data, list):
        return data[0]
    return data


def replace_webhook(
    admin: Any,
    *,
    workspace_id: str,
    channel_id: str,
    expected_revision: int | None,
    webhook_hint: str,
    webhook_url_ciphertext: str,
    key_version: int,
    last_test_at: str,
    actor_id: str,
) -> dict:
    result = admin.rpc(
        "replace_notification_channel_webhook",
        {
            "p_workspace_id": workspace_id,
            "p_channel_id": channel_id,
            "p_expected_revision": expected_revision,
            "p_webhook_hint": webhook_hint,
            "p_webhook_url_ciphertext": webhook_url_ciphertext,
            "p_key_version": key_version,
            "p_last_test_at": last_test_at,
            "p_actor_id": actor_id,
        },
    ).execute()
    return result.data or {"result": "not_found"}


def update_channel(
    admin: Any,
    workspace_id: str,
    channel_id: str,
    values: dict[str, Any],
    expected_revision: int | None = None,
) -> dict | None:
    current = get_channel(admin, workspace_id, channel_id)
    if current is None:
        return None
    if expected_revision is not None and current["revision"] != expected_revision:
        raise RevisionConflictError()
    query = (
        admin.table("notification_channels")
        .update({**values, "revision": current["revision"] + 1})
        .eq("workspace_id", workspace_id)
        .eq("id", channel_id)
        .eq("revision", current["revision"])
    )
    rows = query.execute().data or []
    if not rows:
        raise RevisionConflictError()
    return rows[0]


def update_status(
    admin: Any,
    workspace_id: str,
    channel_id: str,
    values: dict[str, Any],
    *,
    webhook_version: int,
) -> dict | None:
    rows = (
        admin.table("notification_channels")
        .update(values)
        .eq("workspace_id", workspace_id)
        .eq("id", channel_id)
        .eq("webhook_version", webhook_version)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def delete_channel(admin: Any, workspace_id: str, channel_id: str) -> bool:
    rows = (
        admin.table("notification_channels")
        .delete()
        .eq("workspace_id", workspace_id)
        .eq("id", channel_id)
        .execute()
        .data
        or []
    )
    return bool(rows)
