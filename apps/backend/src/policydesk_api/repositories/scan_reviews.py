from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows
from policydesk_api.schemas.scan_reviews import ReviewStatus, ScanReview, ScanReviewEvent

# Every field but the one read from the repository's row.
_REVIEW_COLUMNS = ",".join(
    name for name in ScanReview.model_fields if name != "repository_disconnected_at"
)


def count_completed_reviews(client: Any, workspace_id: str) -> int:
    response = (
        client.table("scan_reviews")
        .select("id", count="exact", head=True)
        .eq("workspace_id", workspace_id)
        .is_("superseded_at", "null")
        .not_.is_("decision", "null")
        .execute()
    )
    return response.count or 0


def list_reviews(
    client: Any,
    workspace_id: str,
    *,
    status: ReviewStatus | None,
    repository_id: str | None,
    pr_number: int | None,
    offset: int,
    limit: int,
) -> list[dict]:
    # The open queue is live work: nothing can be decided for a disconnected repository.
    join = "repositories!inner(connection_id," if status == "open" else "repositories("
    columns = f"{_REVIEW_COLUMNS},{join}disconnected_at)"
    query = client.table("scan_reviews").select(columns).eq("workspace_id", workspace_id)
    if status == "open":
        query = query.not_.is_("repositories.connection_id", "null")
    if status == "superseded":
        query = query.not_.is_("superseded_at", "null")
    elif status is not None:
        query = query.is_("superseded_at", "null")
        query = (
            query.is_("decision", "null")
            if status == "open"
            else query.not_.is_("decision", "null")
        )
    if repository_id is not None:
        query = query.eq("repository_id", repository_id)
    if pr_number is not None:
        query = query.eq("pr_number", pr_number)
    return (
        query.order("created_at", desc=True)
        .order("id", desc=True)
        .range(offset, offset + limit - 1)
        .execute()
        .data
    )


def get_review(client: Any, workspace_id: str, review_id: str) -> dict | None:
    result = (
        client.table("scan_reviews")
        .select(f"{_REVIEW_COLUMNS},repositories(disconnected_at)")
        .eq("workspace_id", workspace_id)
        .eq("id", review_id)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def list_events(
    client: Any, workspace_id: str, review_id: str, offset: int, limit: int
) -> list[dict]:
    return (
        client.table("scan_review_events")
        .select(",".join(ScanReviewEvent.model_fields))
        .eq("workspace_id", workspace_id)
        .eq("review_id", review_id)
        .order("id")
        .range(offset, offset + limit - 1)
        .execute()
        .data
    )


def review_rpc(client: Any, operation: str, params: dict) -> dict:
    return client.rpc(operation, params).execute().data


def get_scan(client: Any, workspace_id: str, scan_id: str) -> dict | None:
    result = (
        client.table("scan_runs")
        .select("id,repository_id,head_sha")
        .eq("workspace_id", workspace_id)
        .eq("id", scan_id)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def get_scan_file_hash(client: Any, scan_id: str, path: str) -> str | None:
    result = (
        client.table("scan_files")
        .select("sha256")
        .eq("scan_run_id", scan_id)
        .eq("path", path)
        .maybe_single()
        .execute()
    )
    return result.data["sha256"] if result and result.data else None


def list_file_findings(client: Any, scan_id: str, path: str) -> list[dict]:
    # A scan has at most 2000 findings, more than one PostgREST page, so read every page.
    return fetch_all_rows(
        lambda: (
            client.table("scan_findings")
            .select("line_start,line_end,rule_id,severity,message")
            .eq("scan_run_id", scan_id)
            .eq("path", path)
            .order("line_start")
            .order("id")
        )
    )


# --- sending a decision to GitHub (service role) ---


def claim_delivery(client: Any, review_id: str, claim: str) -> dict | None:
    params = {"p_review_id": review_id, "p_claim": claim}
    return client.rpc("claim_scan_review_delivery", params).execute().data or None


def finish_delivery(client: Any, review: dict, claim: str, outcome: Any) -> bool:
    params = {
        "p_review_id": review["id"],
        "p_claim": claim,
        "p_revision": review["revision"],
        "p_scan_run_id": review["scan_run_id"],
        "p_generation": review.get("github_generation", 0),
        "p_state": outcome.state,
        "p_code": outcome.code,
        "p_reason": outcome.reason,
        "p_url": outcome.url,
    }
    return bool(client.rpc("finish_scan_review_delivery", params).execute().data)


def get_delivery_scan(client: Any, workspace_id: str, scan_id: str) -> dict | None:
    result = (
        client.table("scan_runs")
        .select(
            "head_sha,provider_run_id,run_attempt,workflow_path,started_at,authority,status,"
            "is_current_trusted,verdict"
        )
        .eq("workspace_id", workspace_id)
        .eq("id", scan_id)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def has_scans(client: Any, workspace_id: str, repository_id: str) -> bool:
    return bool(
        client.table("scan_runs")
        .select("id")
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repository_id)
        .limit(1)
        .execute()
        .data
    )


def get_attempt_result(
    client: Any, workspace_id: str, repository_id: str, run_id: int, attempt: int
) -> dict | None:
    """What is stored about one attempt of a scanner run, if it was imported."""
    result = (
        client.table("scan_runs")
        .select("status,verdict")
        .eq("workspace_id", workspace_id)
        .eq("repository_id", repository_id)
        .eq("provider_run_id", run_id)
        .eq("run_attempt", attempt)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def pending_deliveries(client: Any, repository_id: str) -> list[str]:
    rows = (
        client.table("scan_reviews")
        .select("id")
        .eq("repository_id", repository_id)
        # A send that failed only because GitHub was away is tried again, so a pass cannot linger.
        .or_("github_state.eq.pending,and(github_state.eq.failed,github_code.eq.github_unavailable)")
        .is_("superseded_at", "null")
        .limit(100)
        .execute()
        .data
    )
    return [row["id"] for row in rows]


def claim_check(client: Any, scan_run_id: str, claim: str) -> dict | None:
    params = {"p_scan_run_id": scan_run_id, "p_claim": claim}
    return client.rpc("claim_scan_check", params).execute().data or None


def finish_check(
    client: Any, scan: dict, claim: str, state: str, reason: str | None, resend_review: bool
) -> bool:
    params = {
        "p_scan_run_id": scan["id"],
        "p_claim": claim,
        "p_generation": scan["generation"],
        "p_state": state,
        "p_reason": reason,
        "p_resend_review": resend_review,
    }
    return bool(client.rpc("finish_scan_check", params).execute().data)


def pending_checks(client: Any, repository_id: str) -> list[str]:
    rows = (
        client.table("scan_check_deliveries")
        .select("scan_run_id")
        .eq("repository_id", repository_id)
        .in_("state", ["pending", "failed"])
        .order("updated_at")
        .limit(100)
        .execute()
        .data
    )
    return [row["scan_run_id"] for row in rows]


def requeue_checks(client: Any, repository_id: str, number: int) -> None:
    params = {"p_repository_id": repository_id, "p_pr_number": number}
    client.rpc("requeue_scan_checks", params).execute()


def check_decision(client: Any, scan_run_id: str) -> str | None:
    """The decision that stands for this scan, if a reviewer has made one."""
    rows = (
        client.table("scan_reviews")
        .select("decision")
        .eq("scan_run_id", scan_run_id)
        .is_("superseded_at", "null")
        .limit(1)
        .execute()
        .data
    )
    return rows[0]["decision"] if rows else None


def has_trusted_scan(client: Any, scan: dict) -> bool:
    query = client.table("scan_runs").select("id").eq("repository_id", scan["repository_id"])
    number = scan["pr_number"]
    # A commit shared by several pull requests has no number.
    query = query.is_("pr_number", "null") if number is None else query.eq("pr_number", number)
    return bool(
        query.eq("head_sha", scan["head_sha"])
        .eq("is_current_trusted", True)
        .limit(1)
        .execute()
        .data
    )


def get_pull_author(client: Any, repository_id: str, number: int) -> int | None:
    rows = (
        client.table("scan_pull_authors")
        .select("author_id")
        .eq("repository_id", repository_id)
        .eq("pr_number", number)
        .limit(1)
        .execute()
        .data
    )
    return rows[0]["author_id"] if rows else None


def save_pull_author(client: Any, repository_id: str, number: int, author_id: int) -> None:
    client.table("scan_pull_authors").upsert(
        {"repository_id": repository_id, "pr_number": number, "author_id": author_id},
        on_conflict="repository_id,pr_number",
    ).execute()


def allows_self_approval(client: Any, workspace_id: str) -> bool:
    rows = (
        client.table("scan_review_settings")
        .select("allow_self_approval")
        .eq("workspace_id", workspace_id)
        .limit(1)
        .execute()
        .data
    )
    return bool(rows and rows[0]["allow_self_approval"])


def queue_shared_check(client: Any, repository_id: str, run_id: int, attempt: int) -> None:
    params = {"p_repository_id": repository_id, "p_provider_run_id": run_id}
    client.rpc("queue_shared_scan_check", {**params, "p_run_attempt": attempt}).execute()
