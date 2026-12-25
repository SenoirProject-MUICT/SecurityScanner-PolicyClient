"""The workspace audit log. Reads take the caller's own client, so row level security applies."""

import json
from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows


def list_entries(client: Any, params: dict) -> list[dict]:
    return client.rpc("list_workspace_audit_log", params).execute().data or []


def extent(client: Any, params: dict) -> dict:
    return client.rpc("workspace_audit_log_extent", params).execute().data


def get_entry(client: Any, workspace_id: str, entry_id: int) -> dict | None:
    row = _entries(client, workspace_id).eq("id", entry_id).maybe_single().execute()
    return row.data if row else None


def get_outcome(client: Any, workspace_id: str, operation_id: str) -> dict | None:
    query = _entries(client, workspace_id).eq("operation_id", operation_id)
    row = query.neq("outcome", "started").maybe_single().execute()
    return row.data if row else None


def _entries(client: Any, workspace_id: str) -> Any:
    return client.table("workspace_audit_log").select("*").eq("workspace_id", workspace_id)


def list_people(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: client.rpc("list_workspace_audit_people", {"p_workspace_id": workspace_id})
    )


def workspace_name(client: Any, workspace_id: str) -> str:
    row = client.table("workspaces").select("name").eq("id", workspace_id).maybe_single().execute()
    return (row.data if row else {}).get("name", "")


def record_export(
    admin: Any, user_id: str, request_id: str | None, workspace_id: str, name: str, details: dict
) -> None:
    """Write the "audit.exported" entry, naming the person in the actor header. The header belongs
    to this one request, never to the shared service-role client."""
    call = admin.rpc(
        "record_audit_event",
        {
            "p_workspace_id": workspace_id,
            "p_action": "audit.exported",
            "p_target_type": "workspace",
            "p_target_id": workspace_id,
            "p_target_label": name,
            "p_details": details,
        },
    )
    call.request.headers["x-zentra-actor"] = json.dumps(
        {"kind": "user", "user_id": user_id, "request_id": request_id}
    )
    call.execute()
