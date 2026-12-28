"""The scans and reviews a workspace can still read, whether or not their repository is connected.

Every active member reads scans and findings. Reviews, and counts of them, are only for security
admins and owners.
"""

from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import WRITE_ROLES, require_reviewer_or_above
from policydesk_api.core.rate_limit import get_overview_limiter, reserve
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import overview as overview_repository
from policydesk_api.repositories import repository_integrations as integrations
from policydesk_api.repositories import scan_history as repository
from policydesk_api.schemas.overview import (
    DateSpan,
    OverviewRangeInfo,
    OverviewScans,
    PreviousScanTotals,
    ScanBucket,
    SeverityTotals,
    VerdictCounts,
)
from policydesk_api.schemas.scan import (
    DisconnectedRepository,
    PreviousSeverityTotals,
    PullRequestScan,
    RepositoryScan,
    RepositoryScanCounts,
    RepositoryTrendItem,
    ReviewOutcomeCounts,
    ReviewOutcomeFilter,
    ReviewTrendBucket,
    RiskTypeBucket,
    RiskTypeTrendItem,
    ScanDetail,
    ScanTrends,
    ScanTrendsReviews,
    ScanTrendsRiskTypes,
    ScanTrendsSeverity,
    SeverityBucket,
)
from policydesk_api.services import overview as overview_service
from policydesk_api.services.scan_import import shown_reason

_REVIEW_PERMISSION = "Only security admins and owners can access security reviews."


def _sees_reviews(user: AuthenticatedUser, workspace_id: str) -> bool:
    """Refuses non-members; says whether this member may see reviews."""
    return require_reviewer_or_above(user.supabase, workspace_id, user.id)["role"] in WRITE_ROLES


def _require_repository(user: AuthenticatedUser, workspace_id: str, repository_id: str) -> None:
    if not integrations.get_repository_row(user.supabase, repository_id, workspace_id):
        raise HTTPException(status_code=404, detail="Repository not found.")


def repository_scans(
    user: AuthenticatedUser,
    workspace_id: str,
    repository_id: str,
    *,
    offset: int,
    limit: int,
    outcome: ReviewOutcomeFilter | None,
) -> list[RepositoryScan]:
    sees_reviews = _sees_reviews(user, workspace_id)
    if outcome and not sees_reviews:
        raise HTTPException(status_code=403, detail=_REVIEW_PERMISSION)
    _require_repository(user, workspace_id, repository_id)
    rows = repository.list_scans(
        user.supabase,
        workspace_id,
        repository_id,
        offset=offset,
        limit=limit,
        with_history=True,
        with_reviews=sees_reviews,
        outcome=outcome,
    )
    started = _first_starts(user, repository_id, rows)
    return [RepositoryScan.model_validate(_history_row(row, started)) for row in rows]


def pull_request_scans(
    user: AuthenticatedUser, workspace_id: str, request_id: str, *, offset: int, limit: int
) -> list[PullRequestScan]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    request = integrations.get_review_request_row(user.supabase, request_id, workspace_id)
    if not request:
        raise HTTPException(status_code=404, detail="Pull request not found.")
    rows = repository.list_scans(
        user.supabase,
        workspace_id,
        request["repository_id"],
        offset=offset,
        limit=limit,
        pr_number=request["number"],
    )
    started = _first_starts(user, request["repository_id"], rows)
    if not rows:
        return []
    blocked = _first_blocks(user, request["repository_id"], rows)
    asked = _who_asked(workspace_id, request_id, rows)
    return [
        PullRequestScan.model_validate(
            {
                **_run_row(row, started),
                "blocked_before": row["head_sha"] in blocked
                and blocked[row["head_sha"]] < _age(row),
                "requested_by_name": asked.get((row["provider_run_id"], row["run_attempt"])),
            }
        )
        for row in rows
    ]


def _who_asked(workspace_id: str, request_id: str, rows: list[dict]) -> dict[tuple, str]:
    """Who pressed "Scan again" for each attempt. Only an attempt after the first can have one.

    Read as the server: every member sees the name on the pull request, not the audit log itself.
    """
    if all(row["run_attempt"] == 1 for row in rows):
        return {}
    asked = repository.list_rerun_requesters(get_admin_client(), workspace_id, request_id)
    return {(row["run_id"], row["attempt"]): row["actor_name"] for row in asked}


def _first_blocks(
    user: AuthenticatedUser, repository_id: str, rows: list[dict]
) -> dict[str, tuple]:
    """Each listed commit's first blocked attempt, which may be on another page."""
    heads = sorted({row["head_sha"] for row in rows})
    blocked = repository.list_blocked_attempts(user.supabase, repository_id, heads)
    first: dict[str, tuple] = {}
    for row in blocked:
        age = _age(row)
        first[row["head_sha"]] = min(age, first.get(row["head_sha"], age))
    return first


def _age(row: dict) -> tuple[datetime, int, int]:
    """Orders attempts as ``update_scan_current`` does: by when they finished, then run and attempt.

    One still scanning is newer than every finished one.
    """
    if row.get("status") == "pending":
        finished = datetime.max.replace(tzinfo=UTC)
    elif row["completed_at"]:
        finished = datetime.fromisoformat(row["completed_at"])
    else:
        finished = datetime.min.replace(tzinfo=UTC)
    return finished, row["provider_run_id"], row["run_attempt"]


def scan_counts(
    user: AuthenticatedUser, workspace_id: str, repository_id: str
) -> RepositoryScanCounts:
    sees_reviews = _sees_reviews(user, workspace_id)
    _require_repository(user, workspace_id, repository_id)

    def count(outcome: ReviewOutcomeFilter | None = None) -> int:
        return repository.count_scans(user.supabase, workspace_id, repository_id, outcome)

    return RepositoryScanCounts(
        total=count(),
        open=count("open") if sees_reviews else None,
        completed=count("completed") if sees_reviews else None,
    )


def get_scan(user: AuthenticatedUser, workspace_id: str, scan_id: str) -> ScanDetail:
    sees_reviews = _sees_reviews(user, workspace_id)
    row = repository.get_scan(user.supabase, workspace_id, scan_id, with_reviews=sees_reviews)
    repo = row and integrations.get_repository_row(
        user.supabase, row["repository_id"], workspace_id
    )
    if not row or not repo:
        raise HTTPException(status_code=404, detail="Scan not found.")
    started = _first_starts(user, row["repository_id"], [row])
    return ScanDetail.model_validate({**_history_row(row, started), "repository": repo})


def disconnected_repositories(
    user: AuthenticatedUser, workspace_id: str
) -> list[DisconnectedRepository]:
    sees_reviews = _sees_reviews(user, workspace_id)
    rows = repository.list_disconnected_repositories(user.supabase, workspace_id)
    counts = repository.history_counts(user.supabase, workspace_id) if rows else {}
    listed = []
    for row in rows:
        kept = counts.get(row["id"], {})
        # An installation also lists repositories nobody followed. With no scan there is nothing to say.
        if not (kept or row["relink_on_return"]):
            continue
        listed.append(
            DisconnectedRepository.model_validate(
                {
                    **row,
                    "scan_count": kept.get("scan_count", 0),
                    "review_count": kept.get("review_count", 0) if sees_reviews else None,
                    "open_review_count": kept.get("open_review_count", 0) if sees_reviews else None,
                }
            )
        )
    return listed


def _first_starts(user: AuthenticatedUser, repository_id: str, rows: list[dict]) -> dict[int, str]:
    """When each run that may need rewording first started.

    A re-run keeps its first attempt's event. That attempt may be on another page, or belong to no
    pull request (a push run), so the runs' attempts are read apart from the listed rows.
    """
    runs = {row["provider_run_id"] for row in rows if row["advisory_reason"] == "base_changed"}
    if not runs:
        return {}
    attempts = repository.list_run_attempts(user.supabase, repository_id, sorted(runs))
    started: dict[int, str] = {}
    for row in sorted(attempts, key=lambda row: row["run_attempt"]):
        if row["started_at"]:
            started.setdefault(row["provider_run_id"], row["started_at"])
    return started


def _run_row(row: dict, started: dict[int, str]) -> dict[str, Any]:
    return {
        **row,
        "status": "scanning" if row["status"] == "pending" else row["status"],
        "advisory_reason": shown_reason(
            row["advisory_reason"],
            # Saved on the scan when the pull request's copy goes; until then the copy has it.
            (row.get("merge_requests") or {}).get("provider_created_at") or row.get("pr_opened_at"),
            started.get(row["provider_run_id"]),
        ),
    }


def _history_row(row: dict, started: dict[int, str]) -> dict[str, Any]:
    # The title is saved on the scan when the pull request's copy goes; until then the copy has it.
    title = (row.get("merge_requests") or {}).get("title") or row.get("pr_title")
    return {
        **_run_row(row, started),
        "pr_title": title,
        "review": _outcome(row.get("scan_reviews") or []),
    }


def _outcome(reviews: list[dict]) -> dict | None:
    """The review that speaks for a scan: the current one, else the latest one that was decided."""
    current = [review for review in reviews if review["superseded_at"] is None]
    decided = sorted(
        (review for review in reviews if review["decision"]),
        key=lambda review: review["decided_at"],
    )
    review = current[0] if current else decided[-1] if decided else None
    return {**review, "review_id": review["id"]} if review else None


def scan_trends(
    user: AuthenticatedUser,
    workspace_id: str,
    *,
    from_str: str,
    to_str: str,
    time_zone: str,
    repository_ids: list[str] | None,
) -> ScanTrends:
    """Date-scoped scan and review trends reusing Overview's date rules and rate limit."""
    membership = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    reserve(
        get_overview_limiter(),
        f"{workspace_id}:{user.id}",
        get_settings().overview_rate_limit,
        "Too many Overview or Scan trends requests. Try again in a minute.",
    )
    parsed = overview_service.parse_date_range(from_str, to_str, time_zone)
    is_admin = membership["role"] in WRITE_ROLES
    deduped_repo_ids = list(dict.fromkeys(repository_ids)) if repository_ids else []

    admin = get_admin_client()
    created_at_raw = overview_repository.get_workspace_created_at(admin, workspace_id)
    if not created_at_raw:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    plan = overview_service.build_range_plan(
        parsed, overview_service._parse_timestamp(created_at_raw)
    )
    range_info = OverviewRangeInfo(
        from_date=parsed.from_date.isoformat(),
        to=parsed.to_date.isoformat(),
        time_zone=parsed.time_zone,
        days=plan.days,
        unit=plan.unit,
        workspace_started_at=plan.workspace_started_at,
        workspace_started_date=plan.workspace_started_date.isoformat(),
        effective_from=plan.effective_from.isoformat() if plan.effective_from else None,
        before_workspace_start=plan.before_workspace_start,
        cut_at_workspace_start=plan.cut_at_workspace_start,
        previous=DateSpan(from_date=plan.previous_from.isoformat(), to=plan.previous_to.isoformat())
        if plan.previous_from and plan.previous_to
        else None,
    )

    if plan.before_workspace_start:
        return ScanTrends(
            range=range_info,
            repository_ids=deduped_repo_ids,
            results=OverviewScans(
                total=0,
                counts=VerdictCounts(),
                untrusted_count=0,
                buckets=[],
                recent=[],
                previous=None,
            ),
            severity=ScanTrendsSeverity(
                total=0,
                counts=SeverityTotals(),
                buckets=[],
                previous=None,
            ),
            risk_types=ScanTrendsRiskTypes(items=[], buckets=[]),
            repositories=[],
            reviews=(
                ScanTrendsReviews(
                    total=0,
                    counts=ReviewOutcomeCounts(),
                    median_wait_seconds=None,
                    buckets=[],
                )
                if is_admin
                else None
            ),
        )

    raw = repository.fetch_scan_trends(
        admin,
        workspace_id,
        from_utc=plan.from_utc,
        to_utc=plan.to_utc,
        time_zone=parsed.time_zone,
        unit=plan.unit,
        prev_from_utc=plan.previous_from_utc,
        prev_to_utc=plan.previous_to_utc,
        repository_ids=deduped_repo_ids or None,
        include_reviews=is_admin,
    )
    if not raw:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    slots = overview_service.empty_buckets(plan)

    result_by_key = {item["key"]: item for item in (raw.get("buckets") or [])}
    result_buckets = []
    for start, end, hour in slots:
        hit = result_by_key.get(overview_service._bucket_lookup_key(plan.unit, start, hour))
        result_buckets.append(
            ScanBucket(
                start=start,
                end=end,
                hour=hour,
                total=hit["total"] if hit else 0,
                counts=VerdictCounts.model_validate(hit["counts"]) if hit else VerdictCounts(),
            )
        )

    previous_results: PreviousScanTotals | None = None
    if plan.previous_from and plan.previous_to and raw.get("previous") is not None:
        prev_raw = raw["previous"]
        previous_results = PreviousScanTotals(
            from_date=plan.previous_from.isoformat(),
            to=plan.previous_to.isoformat(),
            total=prev_raw["total"],
            counts=VerdictCounts.model_validate(prev_raw["counts"]),
            untrusted_count=prev_raw["untrusted_count"],
        )

    sev_raw = raw.get("severity") or {}
    sev_by_key = {item["key"]: item for item in (sev_raw.get("buckets") or [])}
    severity_buckets = []
    for start, end, hour in slots:
        hit = sev_by_key.get(overview_service._bucket_lookup_key(plan.unit, start, hour))
        severity_buckets.append(
            SeverityBucket(
                start=start,
                end=end,
                hour=hour,
                total=hit["total"] if hit else 0,
                counts=SeverityTotals.model_validate(hit["counts"]) if hit else SeverityTotals(),
            )
        )

    previous_severity: PreviousSeverityTotals | None = None
    if plan.previous_from and plan.previous_to and sev_raw.get("previous") is not None:
        prev_sev = sev_raw["previous"]
        previous_severity = PreviousSeverityTotals(
            from_date=plan.previous_from.isoformat(),
            to=plan.previous_to.isoformat(),
            total=prev_sev["total"],
            counts=SeverityTotals.model_validate(prev_sev["counts"]),
        )

    rt_raw = raw.get("risk_types") or {}
    rt_by_key = {item["key"]: item for item in (rt_raw.get("buckets") or [])}
    risk_buckets = []
    for start, end, hour in slots:
        hit = rt_by_key.get(overview_service._bucket_lookup_key(plan.unit, start, hour))
        risk_buckets.append(
            RiskTypeBucket(
                start=start,
                end=end,
                hour=hour,
                counts=hit["counts"] if hit else {},
            )
        )

    # Defense in depth: omit reviews even if upstream data ever included them for a reviewer.
    reviews: ScanTrendsReviews | None = None
    if is_admin and raw.get("reviews") is not None:
        rev_raw = raw["reviews"]
        rev_by_key = {item["key"]: item for item in (rev_raw.get("buckets") or [])}
        rev_buckets = []
        for start, end, hour in slots:
            hit = rev_by_key.get(overview_service._bucket_lookup_key(plan.unit, start, hour))
            rev_buckets.append(
                ReviewTrendBucket(
                    start=start,
                    end=end,
                    hour=hour,
                    total=hit["total"] if hit else 0,
                    counts=(
                        ReviewOutcomeCounts.model_validate(hit["counts"])
                        if hit
                        else ReviewOutcomeCounts()
                    ),
                )
            )
        reviews = ScanTrendsReviews(
            total=rev_raw["total"],
            counts=ReviewOutcomeCounts.model_validate(rev_raw["counts"]),
            median_wait_seconds=rev_raw.get("median_wait_seconds"),
            buckets=rev_buckets,
        )

    return ScanTrends(
        range=range_info,
        repository_ids=deduped_repo_ids,
        results=OverviewScans(
            total=raw["total"],
            counts=VerdictCounts.model_validate(raw["counts"]),
            untrusted_count=raw["untrusted_count"],
            buckets=result_buckets,
            recent=raw.get("recent") or [],
            previous=previous_results,
        ),
        severity=ScanTrendsSeverity(
            total=sev_raw.get("total", 0),
            counts=SeverityTotals.model_validate(sev_raw.get("counts") or {}),
            buckets=severity_buckets,
            previous=previous_severity,
        ),
        risk_types=ScanTrendsRiskTypes(
            items=[RiskTypeTrendItem.model_validate(item) for item in (rt_raw.get("items") or [])],
            buckets=risk_buckets,
        ),
        repositories=[
            RepositoryTrendItem.model_validate(item) for item in (raw.get("repositories") or [])
        ],
        reviews=reviews,
    )
