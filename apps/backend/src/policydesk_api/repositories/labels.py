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


def delete_label_row(
    admin: Any,
    workspace_id: str,
    label_id: str,
    *,
    remove_from_policies: bool,
    actor_id: str,
    actor_name: str,
) -> dict | None:
    """``policy_count`` and ``deleted``: a label in use stays unless it is to be removed."""
    return _change_label(
        admin,
        "delete_policy_label",
        workspace_id,
        label_id,
        actor_id,
        actor_name,
        p_remove_from_policies=remove_from_policies,
    )


def merge_label_row(
    admin: Any, workspace_id: str, label_id: str, target_id: str, *, actor_id: str, actor_name: str
) -> dict | None:
    """``label_row`` (the kept label) and ``updated_count``."""
    return _change_label(
        admin,
        "merge_policy_labels",
        workspace_id,
        label_id,
        actor_id,
        actor_name,
        p_target_id=target_id,
    )


def set_label_policies_row(
    admin: Any,
    workspace_id: str,
    label_id: str,
    add: list[str],
    remove: list[str],
    *,
    actor_id: str,
    actor_name: str,
) -> dict | None:
    """``label_row``, ``updated_count`` and ``skipped_policy_ids`` (already full)."""
    return _change_label(
        admin,
        "set_policy_label_policies",
        workspace_id,
        label_id,
        actor_id,
        actor_name,
        p_add=add,
        p_remove=remove,
    )


def _change_label(
    admin: Any,
    function: str,
    workspace_id: str,
    label_id: str,
    actor_id: str,
    actor_name: str,
    **params: Any,
) -> dict | None:
    """One transaction. No row means the workspace has no such label."""
    rows = (
        admin.rpc(
            function,
            {
                "p_workspace_id": workspace_id,
                "p_label_id": label_id,
                "p_actor_id": actor_id,
                "p_actor_name": actor_name,
                **params,
            },
        )
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None
