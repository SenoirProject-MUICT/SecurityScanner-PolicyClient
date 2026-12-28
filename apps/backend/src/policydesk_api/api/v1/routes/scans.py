from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.permissions import require_reviewer_or_above
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.schemas.scan import (
    DisconnectedRepository,
    PullRequestScan,
    RepositoryScan,
    RepositoryScanCounts,
    ReviewOutcomeFilter,
    ScanDetail,
    ScanFile,
    ScanFinding,
    ScanTrends,
)
from policydesk_api.services import scan_history

router = APIRouter(tags=["scans"])


@router.get(
    "/workspaces/{workspace_id}/scans/trends",
    responses={
        403: {
            "model": ErrorResponse,
            "description": "The caller is not an active member of this workspace.",
        },
        422: {
            "model": ErrorResponse,
            "description": "Invalid date range (must be from <= to, at most 366 days, valid IANA time zone).",
        },
        429: {
            "model": ErrorResponse,
            "description": "Too many Overview or Scan trends requests. See `Retry-After`.",
        },
    },
)
def get_scan_trends(
    workspace_id: UUID,
    user: CurrentUser,
    from_date: Annotated[
        str,
        Query(
            alias="from",
            min_length=10,
            max_length=10,
            description="Start calendar date (YYYY-MM-DD, inclusive) in `time_zone`.",
        ),
    ],
    to_date: Annotated[
        str,
        Query(
            alias="to",
            min_length=10,
            max_length=10,
            description="End calendar date (YYYY-MM-DD, inclusive) in `time_zone`.",
        ),
    ],
    time_zone: Annotated[
        str,
        Query(
            min_length=1,
            max_length=100,
            description="IANA time zone name used to split days and hours.",
        ),
    ],
    repository_id: Annotated[
        list[UUID] | None,
        Query(
            max_length=100,
            description="Optional repository ID filter. Repeat the parameter for multiple repositories.",
        ),
    ] = None,
) -> ScanTrends:
    """Results, severity, risk types, repositories, and reviews over a date range.
    Each commit counts once with its last finished trusted result; unconfirmed results are left out
    and counted separately. Reviews are omitted for reviewers."""
    return scan_history.scan_trends(
        user,
        str(workspace_id),
        from_str=from_date,
        to_str=to_date,
        time_zone=time_zone,
        repository_ids=[str(rid) for rid in repository_id] if repository_id else None,
    )


@router.get("/repositories/disconnected")
def disconnected_repositories(
    user: CurrentUser, workspace_id: UUID
) -> list[DisconnectedRepository]:
    """The workspace's disconnected repositories, the latest to go first."""
    return scan_history.disconnected_repositories(user, str(workspace_id))


@router.get("/repositories/{repository_id}/scans")
def repository_scans(
    repository_id: UUID,
    user: CurrentUser,
    workspace_id: UUID,
    offset: int = Query(0, ge=0, le=100_000),
    limit: int = Query(25, ge=1, le=100),
    outcome: ReviewOutcomeFilter | None = None,
) -> list[RepositoryScan]:
    """A repository's scans, newest first, connected or not. Only security admins and owners may
    filter by review outcome."""
    return scan_history.repository_scans(
        user,
        str(workspace_id),
        str(repository_id),
        offset=offset,
        limit=limit,
        outcome=outcome,
    )


@router.get("/repositories/{repository_id}/scans/counts")
def repository_scan_counts(
    repository_id: UUID, user: CurrentUser, workspace_id: UUID
) -> RepositoryScanCounts:
    return scan_history.scan_counts(user, str(workspace_id), str(repository_id))


@router.get("/review-requests/{request_id}/scans")
def pull_request_scans(
    request_id: UUID,
    user: CurrentUser,
    workspace_id: UUID,
    offset: int = Query(0, ge=0, le=100_000),
    limit: int = Query(25, ge=1, le=100),
) -> list[PullRequestScan]:
    return scan_history.pull_request_scans(
        user, str(workspace_id), str(request_id), offset=offset, limit=limit
    )


@router.get("/scans/{scan_id}")
def read_scan(scan_id: UUID, user: CurrentUser, workspace_id: UUID) -> ScanDetail:
    return scan_history.get_scan(user, str(workspace_id), str(scan_id))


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
