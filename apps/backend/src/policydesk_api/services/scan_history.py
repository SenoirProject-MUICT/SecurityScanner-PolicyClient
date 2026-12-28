"""The scans and reviews a workspace can still read, whether or not their repository is connected.

Every active member reads scans and findings. Reviews, and counts of them, are only for security
admins and owners.
"""

from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import WRITE_ROLES, require_reviewer_or_above
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import repository_integrations as integrations
from policydesk_api.repositories import scan_history as repository
from policydesk_api.schemas.scan import (
    DisconnectedRepository,
    PullRequestScan,
    RepositoryScan,
    RepositoryScanCounts,
    ReviewOutcomeFilter,
    ScanDetail,
)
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
