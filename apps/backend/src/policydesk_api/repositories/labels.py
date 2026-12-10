from typing import Any


def list_label_rows(client: Any, workspace_id: str) -> list[dict]:
    return (
        client.table("policy_labels")
        .select("*")
        .eq("workspace_id", workspace_id)
        .order("name")
        .execute()
        .data
        or []
    )


def create_label_row(
    client: Any, workspace_id: str, owner_id: str, created_by: str, name: str
) -> dict:
    return (
        client.table("policy_labels")
        .insert(
            {
                "name": name,
                "workspace_id": workspace_id,
                "owner_id": owner_id,
                "created_by": created_by,
            }
        )
        .select("*")
        .single()
        .execute()
        .data
    )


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


def rename_label_row(admin: Any, workspace_id: str, label_id: str, name: str) -> dict | None:
    rows = (
        admin.rpc(
            "rename_policy_label",
            {
                "p_workspace_id": workspace_id,
                "p_label_id": label_id,
                "p_new_name": name,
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
