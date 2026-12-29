from datetime import UTC, datetime
from typing import Any

from postgrest.exceptions import APIError

from policydesk_api.repositories import workspaces as workspaces_repo
from policydesk_api.repositories.pagination import (
    PAGE_SIZE,
    ResponseTooLargeError,
    TooManyRowsError,
    fetch_all_rows,
    fetch_all_rows_by_id,
)


def _apply_policy_filters(
    query: Any,
    workspace_id: str,
    *,
    status: str | None = None,
    as_of: str | None = None,
    severity: str | None = None,
) -> Any:
    query = query.eq("workspace_id", workspace_id)
    if status is not None:
        query = query.eq("status", status)
    if severity is not None:
        query = query.eq("severity", severity)
    if status == "active" and as_of is not None:
        # Match client getPolicyLifecycle(): inclusive on both ends.
        query = query.or_(f"effective_from.is.null,effective_from.lte.{as_of}").or_(
            f"effective_until.is.null,effective_until.gte.{as_of}"
        )
    return query


def list_policy_rows(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policies")
            .select("*")
            .eq("workspace_id", workspace_id)
            .order("updated_at", desc=True)
            .order("id")
        )
    )


# What the scanner's fetch-all endpoint reads. Explicit columns, never `*`: no owner, author or
# reviewer fields leave the platform through it.
SCANNER_COLUMNS = "id,workspace_id,version,name,description,labels,status,severity,effective_from,effective_until,updated_at"
# Drafts, pending and rejected policies are unreviewed: they are never read for a key.
SCANNER_STATUSES = ("active", "inactive")
SCANNER_PAGE_SIZE = PAGE_SIZE


def _text_bytes(row: dict) -> int:
    """UTF-8 bytes of the free text of one row. JSON encoding never makes text shorter, so the
    sum over rows is a lower bound of the response size."""
    return sum(len((row.get(key) or "").encode("utf-8")) for key in ("name", "description"))


def list_scanner_policy_rows(
    client: Any, workspace_id: str, max_rows: int, max_bytes: int | None = None
) -> list[dict]:
    """Every active and inactive policy of one workspace, ordered by id.

    Reads in keyset pages (``id > last id``), so a policy added or removed between two pages
    cannot make the next page skip a row, and pages until an empty one. More than ``max_rows``
    raises ``TooManyRowsError``: the caller must never be handed a silently partial set.

    With ``max_bytes`` it also stops as soon as the name and description text read so far cannot
    fit, raising ``ResponseTooLargeError`` instead of reading and encoding the rest. That is a
    lower bound, so it never refuses a snapshot that fits; the exact size is checked on the body.
    """
    rows: list[dict] = []
    text_bytes = 0
    last_id: str | None = None
    while True:
        query = (
            client.table("policies")
            .select(SCANNER_COLUMNS)
            .eq("workspace_id", workspace_id)
            .in_("status", list(SCANNER_STATUSES))
            .order("id")
        )
        if last_id is not None:
            query = query.gt("id", last_id)
        batch = query.limit(SCANNER_PAGE_SIZE).execute().data or []
        rows.extend(batch)
        if len(rows) > max_rows:
            raise TooManyRowsError(max_rows)
        if max_bytes is not None:
            text_bytes += sum(_text_bytes(row) for row in batch)
            if text_bytes > max_bytes:
                raise ResponseTooLargeError(max_bytes)
        # Only an empty page proves the end: a server configured with a lower max-rows than
        # SCANNER_PAGE_SIZE returns a short page that is not the last one.
        if not batch:
            return rows
        last_id = batch[-1]["id"]


def list_policy_page(
    client: Any,
    workspace_id: str,
    *,
    status: str | None = None,
    as_of: str | None = None,
    severity: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[dict], int]:
    """Return one page of workspace policies and the total matching row count.

    When ``status == "active"`` and ``as_of`` (YYYY-MM-DD) is provided, scheduled
    (``effective_from > as_of``) and expired (``effective_until < as_of``) policies are
    excluded to match the client lifecycle rules. When ``offset`` is past the end of the
    result set, PostgREST responds with ``PGRST103`` (HTTP 416); return an empty page with
    the real total instead of failing.
    """
    query = _apply_policy_filters(
        client.table("policies").select("*", count="exact"),
        workspace_id,
        status=status,
        as_of=as_of,
        severity=severity,
    )
    try:
        response = (
            query.order("updated_at", desc=True)
            .order("id")
            .range(offset, offset + limit - 1)
            .execute()
        )
    except APIError as error:
        if error.code != "PGRST103":
            raise
        count_response = _apply_policy_filters(
            client.table("policies").select("id", count="exact", head=True),
            workspace_id,
            status=status,
            as_of=as_of,
            severity=severity,
        ).execute()
        return [], count_response.count or 0
    rows = response.data or []
    total = response.count if response.count is not None else len(rows)
    return rows, total


def list_policy_label_names(client: Any, workspace_id: str) -> list[str]:
    """Every label name on any of the workspace's policies, with repeats."""
    rows = fetch_all_rows(
        lambda: (
            client.table("policies").select("labels").eq("workspace_id", workspace_id).order("id")
        )
    )
    return [label for row in rows for label in row.get("labels") or []]


def get_bulk_policy_rows(client: Any, workspace_id: str, ids: list[str]) -> list[dict]:
    # Keep PostgREST URLs small and never load the policy bodies.
    rows = []
    for start in range(0, len(ids), 50):
        rows.extend(
            client.table("policies")
            .select("id,workspace_id,name,version,status,updated_at,effective_from")
            .eq("workspace_id", workspace_id)
            .in_("id", ids[start : start + 50])
            .execute()
            .data
        )
    return rows


def apply_policy_changes(
    client: Any, workspace_id: str, actor_id: str, actor_name: str, changes: list[dict]
) -> list[dict]:
    return (
        client.rpc(
            "apply_policy_changes",
            {
                "p_workspace_id": workspace_id,
                "p_actor_id": actor_id,
                "p_actor_name": actor_name,
                "p_changes": changes,
            },
        )
        .execute()
        .data
    )


def list_policy_name_rows(client: Any, workspace_id: str, page_size: int) -> list[dict]:
    """The id and name of every policy in the workspace."""
    return fetch_all_rows_by_id(
        lambda: client.table("policies").select("id,name").eq("workspace_id", workspace_id),
        page_size,
    )


def list_policy_rows_by_ids(
    client: Any, workspace_id: str, policy_ids: list[str], page_size: int
) -> list[dict]:
    """Those of the given policies that are in this workspace."""
    return fetch_all_rows_by_id(
        lambda: (
            client.table("policies")
            .select("*")
            .eq("workspace_id", workspace_id)
            .in_("id", policy_ids)
        ),
        page_size,
    )


def list_approval_event_rows_for(
    client: Any, workspace_id: str, policy_ids: list[str], page_size: int, max_rows: int
) -> list[dict]:
    """The history of the given policies in this workspace, in no useful order. More than
    ``max_rows`` raises ``TooManyRowsError``."""
    return fetch_all_rows_by_id(
        lambda: (
            client.table("policy_approval_events")
            .select("*")
            .eq("workspace_id", workspace_id)
            .in_("policy_id", policy_ids)
        ),
        page_size,
        max_rows,
    )


def get_policy_row(client: Any, policy_id: str, workspace_id: str) -> dict | None:
    return _maybe_data(
        client.table("policies")
        .select("*")
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )


def create_policy_row(client: Any, values: dict, required_labels: list[str] | None = None) -> dict:
    """``required_labels`` are the library labels the policy uses: the database refuses the insert
    when one has gone since it was read."""
    if not required_labels:
        return client.table("policies").insert(values).select("*").single().execute().data
    return (
        client.rpc(
            "create_policy_with_labels",
            {"p_policy": values, "p_required_labels": required_labels},
        )
        .execute()
        .data[0]
    )


def transition_policy_row(
    client: Any,
    policy_id: str,
    workspace_id: str,
    from_statuses: list[str],
    version: int,
    values: dict,
    *,
    actor_id: str | None = None,
    actor_name: str | None = None,
    expected_labels: list[str] | None = None,
    required_labels: list[str] | None = None,
) -> dict | None:
    """Apply a workflow change only if the policy is still in the reviewed state and version.

    A new version also replaces the content, so it is refused when the labels are no longer
    ``expected_labels``, or a label in ``required_labels`` has gone from the library."""
    if "version" in values:
        update_submission = "submitted_by" in values or "submitted_at" in values
        rows = (
            client.rpc(
                "update_policy_with_version",
                {
                    "p_policy_id": policy_id,
                    "p_workspace_id": workspace_id,
                    "p_from_statuses": from_statuses,
                    "p_expected_version": version,
                    "p_new_version": values["version"],
                    "p_name": values["name"],
                    "p_description": values.get("description") or "",
                    "p_labels": values.get("labels") or [],
                    "p_severity": values.get("severity"),
                    "p_effective_from": values.get("effective_from"),
                    "p_effective_until": values.get("effective_until"),
                    "p_status": values["status"],
                    "p_update_submission": update_submission,
                    "p_submitted_by": values.get("submitted_by"),
                    "p_submitted_at": values.get("submitted_at"),
                    "p_actor_id": actor_id,
                    "p_actor_name": actor_name,
                    "p_expected_labels": expected_labels,
                    "p_required_labels": required_labels or [],
                },
            )
            .execute()
            .data
            or []
        )
        return rows[0] if rows else None

    values["updated_at"] = datetime.now(UTC).isoformat()
    return _maybe_data(
        client.table("policies")
        .update(values)
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .in_("status", from_statuses)
        .eq("version", version)
        .select("*")
        .maybe_single()
        .execute()
    )


def update_policy_labels_row(
    client: Any,
    policy_id: str,
    workspace_id: str,
    version: int,
    expected_labels: list[str],
    labels: list[str],
    *,
    actor_id: str,
    actor_name: str,
    required_labels: list[str] | None = None,
) -> dict | None:
    """Change only an approved policy's labels, if it still has this version and these labels."""
    rows = (
        client.rpc(
            "update_policy_labels",
            {
                "p_policy_id": policy_id,
                "p_workspace_id": workspace_id,
                "p_expected_version": version,
                "p_expected_labels": expected_labels,
                "p_labels": labels,
                "p_actor_id": actor_id,
                "p_actor_name": actor_name,
                "p_required_labels": required_labels or [],
            },
        )
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def delete_policy_row(client: Any, policy_id: str, workspace_id: str) -> bool:
    return bool(
        client.table("policies")
        .delete()
        .eq("id", policy_id)
        .eq("workspace_id", workspace_id)
        .execute()
        .data
    )


def count_active_writers(admin: Any, workspace_id: str) -> int:
    """Active members who may approve policies: the owner and security admins."""
    return (
        admin.table("workspace_memberships")
        .select("id", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .in_("role", ("owner", "security_admin"))
        .eq("status", "active")
        .execute()
        .count
        or 0
    )


def list_activity_rows(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policy_activity")
            .select("*")
            .eq("workspace_id", workspace_id)
            .order("occurred_at", desc=True)
            .order("id")
        )
    )


def get_review_enabled(client: Any, workspace_id: str) -> bool:
    row = _maybe_data(
        client.table("workspaces")
        .select("policy_review_enabled")
        .eq("id", workspace_id)
        .maybe_single()
        .execute()
    )
    return bool(row and row["policy_review_enabled"])


def set_review_enabled(
    admin: Any, workspace_id: str, enabled: bool, actor_id: str, actor_name: str
) -> int:
    """Change the setting atomically; returns how many policies went back to draft."""
    return (
        admin.rpc(
            "set_workspace_policy_review",
            {
                "p_workspace_id": workspace_id,
                "p_enabled": enabled,
                "p_actor_id": actor_id,
                "p_actor_name": actor_name,
            },
        )
        .execute()
        .data
        or 0
    )


def count_policies_with_status(client: Any, workspace_id: str, status: str) -> int:
    return (
        client.table("policies")
        .select("id", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .eq("status", status)
        .execute()
        .count
        or 0
    )


def create_activity_row(
    client: Any,
    workspace_id: str,
    owner_id: str,
    policy_id: str,
    policy_name: str,
    activity_type: str,
) -> None:
    client.table("policy_activity").insert(
        {
            "workspace_id": workspace_id,
            "owner_id": owner_id,
            "policy_id": policy_id,
            "policy_name": policy_name,
            "activity_type": activity_type,
        }
    ).execute()


def list_approval_event_rows(client: Any, workspace_id: str, policy_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policy_approval_events")
            .select("*")
            .eq("workspace_id", workspace_id)
            .eq("policy_id", policy_id)
            .order("occurred_at", desc=True)
            .order("id")
        )
    )


def create_approval_event_row(admin: Any, values: dict) -> dict:
    return admin.table("policy_approval_events").insert(values).select("*").single().execute().data


def list_policy_version_rows(client: Any, workspace_id: str, policy_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("policy_versions")
            .select("*")
            .eq("workspace_id", workspace_id)
            .eq("policy_id", policy_id)
            .order("version", desc=True)
        )
    )


def get_policy_version_row(
    client: Any, workspace_id: str, policy_id: str, version: int
) -> dict | None:
    return _maybe_data(
        client.table("policy_versions")
        .select("*")
        .eq("workspace_id", workspace_id)
        .eq("policy_id", policy_id)
        .eq("version", version)
        .maybe_single()
        .execute()
    )


# Columns read by the daily policy end-date reminder job (no policy description or free text).
REMINDER_COLUMNS = "id,workspace_id,owner_id,name,effective_until"


def list_policies_ending_on(client: Any, dates: list[str]) -> list[dict]:
    """Active policies whose end date matches any of ``dates`` (YYYY-MM-DD), across all
    active workspaces. Intended for the service-role reminder job."""
    wanted = sorted(set(dates))
    if not wanted:
        return []
    rows = fetch_all_rows_by_id(
        lambda: (
            client.table("policies")
            .select(REMINDER_COLUMNS)
            .eq("status", "active")
            .in_("effective_until", wanted)
        )
    )
    if not rows:
        return []
    active_ids = workspaces_repo.filter_active_ids(
        client, [str(row["workspace_id"]) for row in rows if row.get("workspace_id")]
    )
    return [row for row in rows if str(row.get("workspace_id")) in active_ids]


def _maybe_data(response: Any) -> dict | None:
    # maybe_single() can return no response object at all when nothing matches.
    return response.data if response is not None else None
