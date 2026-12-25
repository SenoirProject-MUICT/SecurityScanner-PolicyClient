from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows


def list_label_rows(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policy_labels")
            .select("*")
            .eq("workspace_id", workspace_id)
            .order("name")
            .order("id")
        )
    )


def create_label_row(
    client: Any,
    workspace_id: str,
    owner_id: str,
    created_by: str,
    name: str,
    *,
    color: str | None = None,
    description: str | None = None,
) -> dict:
    values = {
        "name": name,
        "workspace_id": workspace_id,
        "owner_id": owner_id,
        "created_by": created_by,
    }
    # Left out, not null: the database works out the colour and the description is empty.
    if color is not None:
        values["color"] = color
    if description is not None:
        values["description"] = description
    return client.table("policy_labels").insert(values).select("*").single().execute().data


def get_label_row(client: Any, label_id: str, workspace_id: str) -> dict | None:
    response = (
        client.table("policy_labels")
        .select("id,name")
        .eq("id", label_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )
    return response.data if response is not None else None


def count_policies_with_label(client: Any, workspace_id: str, label_name: str) -> int:
    return (
        client.table("policies")
        .select("id", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .contains("labels", [label_name])
        .execute()
        .count
        or 0
    )


def rename_label_row(
    admin: Any,
    workspace_id: str,
    label_id: str,
    name: str,
    *,
    color: str | None = None,
    description: str | None = None,
    actor_id: str | None = None,
    actor_name: str | None = None,
) -> dict | None:
    """``actor_id`` and ``actor_name`` go into the history of each policy that has the label."""
    rows = (
        admin.rpc(
            "update_policy_label",
            {
                "p_workspace_id": workspace_id,
                "p_label_id": label_id,
                "p_new_name": name,
                "p_color": color,
                "p_description": description,
                "p_actor_id": actor_id,
                "p_actor_name": actor_name,
            },
        )
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def delete_label_row(client: Any, label_id: str, workspace_id: str) -> None:
    client.table("policy_labels").delete().eq("id", label_id).eq(
        "workspace_id", workspace_id
    ).execute()
