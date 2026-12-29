"""Reads of the scans kept for a repository, connected or not, each with its review's outcome.

Every read runs with the caller's client, so row-level security limits it to their workspaces and
hides reviews from people who may not see them.
"""

from datetime import datetime
from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows
from policydesk_api.schemas.scan import ReviewOutcomeFilter, ScanRun

_RUN_COLUMNS = ",".join(ScanRun.model_fields)
_REVIEWS = "scan_reviews!scan_reviews_scan_run_id_fkey"
_REVIEW_COLUMNS = (
    "id,decision,severity,suggested_severity,risk_type_keys,assignee_id,decided_by,decided_at,"
    "superseded_at"
)


def list_scans(
    client: Any,
    workspace_id: str,
    repository_id: str,
    *,
    offset: int,
    limit: int,
    pr_number: int | None = None,
    with_history: bool = False,
    with_reviews: bool = False,
    outcome: ReviewOutcomeFilter | None = None,
) -> list[dict]:
    """Newest first. with_history adds the title; with_reviews the reviews that name each scan."""
    columns = f"{_RUN_COLUMNS},merge_requests(provider_created_at,title)"
    if with_history:
        columns += ",pr_title,pr_opened_at"
    if with_reviews:
        join = f"{_REVIEWS}!inner" if outcome else _REVIEWS
        columns += f",{join}({_REVIEW_COLUMNS})"
    query = (
        client.table("scan_runs")
        .select(columns)
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repository_id)
    )
    if pr_number is not None:
        query = query.eq("pr_number", pr_number)
    return (
        _with_outcome(query, outcome)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .range(offset, offset + limit - 1)
        .execute()
        .data
    )


def count_scans(
    client: Any,
    workspace_id: str,
    repository_id: str,
    outcome: ReviewOutcomeFilter | None = None,
) -> int:
    columns = f"id,{_REVIEWS}!inner(id)" if outcome else "id"
    query = (
        client.table("scan_runs")
        .select(columns, count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repository_id)
    )
    return _with_outcome(query, outcome).execute().count or 0


def get_scan(client: Any, workspace_id: str, scan_id: str, *, with_reviews: bool) -> dict | None:
    columns = f"{_RUN_COLUMNS},pr_title,pr_opened_at,merge_requests(provider_created_at,title)"
    if with_reviews:
        columns += f",{_REVIEWS}({_REVIEW_COLUMNS})"
    result = (
        client.table("scan_runs")
        .select(columns)
        .eq("workspace_id", workspace_id)
        .eq("id", scan_id)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def list_run_attempts(client: Any, repository_id: str, provider_run_ids: list[int]) -> list[dict]:
    """Every attempt of these runs, whichever pull request each belongs to, or none."""
    return (
        client.table("scan_runs")
        .select("provider_run_id,run_attempt,started_at")
        .eq("repository_id", repository_id)
        .in_("provider_run_id", provider_run_ids)
        .order("run_attempt")  # first attempts first, should the answer be cut short
        .execute()
        .data
    )


def history_counts(client: Any, workspace_id: str) -> dict[str, dict]:
    """Counts per repository that has a scan. Review counts are zero for those who see no reviews."""
    params = {"p_workspace_id": workspace_id}
    rows = client.rpc("repository_history_counts", params).execute().data or []
    return {row["repository_id"]: row for row in rows}


def list_disconnected_repositories(client: Any, workspace_id: str) -> list[dict]:
    return fetch_all_rows(
        lambda: (
            client.table("repositories")
            .select(
                "id,name,full_name,account_login,disconnected_at,disconnected_reason,"
                "relink_on_return"
            )
            .eq("workspace_id", workspace_id)
            .is_("connection_id", "null")
            .order("disconnected_at", desc=True)
            .order("full_name")
            .order("id")
        )
    )


def _with_outcome(query: Any, outcome: ReviewOutcomeFilter | None) -> Any:
    if outcome == "completed":
        return query.not_.is_("scan_reviews.decision", "null")
    if outcome == "open":
        return query.is_("scan_reviews.decision", "null").is_("scan_reviews.superseded_at", "null")
    return query


def fetch_scan_trends(
    admin: Any,
    workspace_id: str,
    *,
    from_utc: datetime,
    to_utc: datetime,
    time_zone: str,
    unit: str,
    prev_from_utc: datetime | None,
    prev_to_utc: datetime | None,
    repository_ids: list[str] | None,
    include_reviews: bool,
) -> dict | None:
    """Service-only RPC for Scan trends; caller must verify workspace membership and role first."""
    return (
        admin.rpc(
            "scan_trends",
            {
                "p_workspace_id": workspace_id,
                "p_from": from_utc.isoformat(),
                "p_to": to_utc.isoformat(),
                "p_time_zone": time_zone,
                "p_unit": unit,
                "p_prev_from": prev_from_utc.isoformat() if prev_from_utc else None,
                "p_prev_to": prev_to_utc.isoformat() if prev_to_utc else None,
                "p_repository_ids": repository_ids,
                "p_include_reviews": include_reviews,
            },
        )
        .execute()
        .data
    )


def latest_scan(client: Any, repository_id: str, pr_number: int) -> dict | None:
    """The pull request's newest attempt, in GitHub's order rather than the order of import."""
    rows = (
        client.table("scan_runs")
        .select(
            "head_sha,provider_run_id,run_attempt,workflow_path,status,advisory_reason,"
            "created_at,started_at"
        )
        .eq("repository_id", repository_id)
        .eq("pr_number", pr_number)
        .order("provider_run_id", desc=True)
        .order("run_attempt", desc=True)
        .limit(1)
        .execute()
        .data
    )
    return rows[0] if rows else None


def list_blocked_attempts(client: Any, repository_id: str, head_shas: list[str]) -> list[dict]:
    """Every blocked scan of these commits, on whichever pull request."""
    return fetch_all_rows(
        lambda: (
            client.table("scan_runs")
            .select("head_sha,provider_run_id,run_attempt,status,completed_at")
            .eq("repository_id", repository_id)
            .eq("verdict", "block")
            .in_("head_sha", head_shas)
            .order("id")
        )
    )


def list_rerun_requesters(admin: Any, workspace_id: str, request_id: str) -> list[dict]:
    """Who GitHub accepted "Scan again" from: run, attempt and name. The log is closed to us."""
    params = {"p_workspace_id": workspace_id, "p_request_id": request_id}
    return fetch_all_rows(lambda: admin.rpc("scan_rerun_requesters", params))
