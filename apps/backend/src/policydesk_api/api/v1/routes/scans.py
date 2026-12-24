from typing import cast
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.permissions import require_reviewer_or_above
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.schemas.scan import ScanFile, ScanFinding, ScanRun
from policydesk_api.services.scan_import import shown_reason

router = APIRouter(tags=["scans"])
_RUN_FIELDS = ",".join(ScanRun.model_fields)


def _first_starts(
    user: CurrentUser, workspace_id: str, repo_id: str, rows: list[dict]
) -> dict[int, str]:
    """When each run that may need rewording first started.

    A re-run keeps its first attempt's event. That attempt may be on another page, or belong to no
    pull request (a push run), so it is read apart from the listed rows.
    """
    runs = {row["provider_run_id"] for row in rows if row["advisory_reason"] == "base_changed"}
    if not runs:
        return {}
    attempts = (
        user.supabase.table("scan_runs")
        .select("provider_run_id,started_at")
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repo_id)
        .in_("provider_run_id", sorted(runs))
        .not_.is_("started_at", "null")
        .order("run_attempt")  # first attempts first, should the answer be cut short
        .execute()
        .data
    )
    started: dict[int, str] = {}
    for row in cast(list[dict], attempts):
        started.setdefault(row["provider_run_id"], row["started_at"])
    return started


def _scan_history(
    user: CurrentUser, workspace_id: str, repo_id: str, number: int | None, offset: int, limit: int
) -> list[ScanRun]:
    query = (
        user.supabase.table("scan_runs")
        .select(f"{_RUN_FIELDS},merge_requests(provider_created_at)")
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repo_id)
    )
    if number is not None:
        query = query.eq("pr_number", number)
    rows = (
        query.order("created_at", desc=True)
        .order("id", desc=True)
        .range(offset, offset + limit - 1)
        .execute()
        .data
    )
    rows = cast(list[dict], rows)
    started = _first_starts(user, workspace_id, repo_id, rows)
    return [
        ScanRun.model_validate(
            {
                **row,
                "status": "scanning" if row["status"] == "pending" else row["status"],
                "advisory_reason": shown_reason(
                    row["advisory_reason"],
                    (row.get("merge_requests") or {}).get("provider_created_at"),
                    started.get(row["provider_run_id"]),
                ),
            }
        )
        for row in rows
    ]


@router.get("/repositories/{repository_id}/scans")
def repository_scans(
    repository_id: UUID,
    user: CurrentUser,
    workspace_id: UUID,
    offset: int = Query(0, ge=0, le=100_000),
    limit: int = Query(25, ge=1, le=100),
) -> list[ScanRun]:
    workspace, repo_id = str(workspace_id), str(repository_id)
    require_reviewer_or_above(user.supabase, workspace, user.id)
    if not repository.get_repository_row(user.supabase, repo_id, workspace):
        raise HTTPException(status_code=404, detail="Repository not found.")
    return _scan_history(user, workspace, repo_id, None, offset, limit)


@router.get("/review-requests/{request_id}/scans")
def pull_request_scans(
    request_id: UUID,
    user: CurrentUser,
    workspace_id: UUID,
    offset: int = Query(0, ge=0, le=100_000),
    limit: int = Query(25, ge=1, le=100),
) -> list[ScanRun]:
    workspace = str(workspace_id)
    require_reviewer_or_above(user.supabase, workspace, user.id)
    row = repository.get_review_request_row(user.supabase, str(request_id), workspace)
    if not row:
        raise HTTPException(status_code=404, detail="Pull request not found.")
    return _scan_history(user, workspace, row["repository_id"], row["number"], offset, limit)


def _require_scan(user: CurrentUser, workspace_id: UUID, scan_id: UUID) -> None:
    workspace = str(workspace_id)
    require_reviewer_or_above(user.supabase, workspace, user.id)
    scan = (
        user.supabase.table("scan_runs")
        .select("id")
        .eq("workspace_id", workspace)
        .eq("id", str(scan_id))
        .maybe_single()
        .execute()
    )
    if not scan or not scan.data:
        raise HTTPException(status_code=404, detail="Scan not found.")


@router.get("/scans/{scan_id}/findings")
def scan_findings(
    scan_id: UUID,
    user: CurrentUser,
    workspace_id: UUID,
    offset: int = Query(0, ge=0, le=2000),
    limit: int = Query(100, ge=1, le=100),
) -> list[ScanFinding]:
    _require_scan(user, workspace_id, scan_id)
    rows = (
        user.supabase.table("scan_findings")
        .select(",".join(ScanFinding.model_fields))
        .eq("scan_run_id", str(scan_id))
        .order("path")
        .order("line_start")
        .order("id")
        .range(offset, offset + limit - 1)
        .execute()
        .data
    )
    return [ScanFinding.model_validate(row) for row in rows]


@router.get("/scans/{scan_id}/files")
def scan_files(
    scan_id: UUID,
    user: CurrentUser,
    workspace_id: UUID,
    offset: int = Query(0, ge=0, le=100_000),
    limit: int = Query(100, ge=1, le=100),
) -> list[ScanFile]:
    _require_scan(user, workspace_id, scan_id)
    rows = (
        user.supabase.table("scan_files")
        .select(",".join(ScanFile.model_fields))
        .eq("scan_run_id", str(scan_id))
        .order("path")
        .range(offset, offset + limit - 1)
        .execute()
        .data
    )
    return [ScanFile.model_validate(row) for row in rows]
