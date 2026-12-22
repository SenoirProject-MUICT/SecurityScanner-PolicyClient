from typing import Any

from policydesk_api.repositories.pagination import fetch_all_rows
from policydesk_api.schemas.scan_reviews import ReviewStatus, ScanReview, ScanReviewEvent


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
    query = (
        client.table("scan_reviews")
        .select(",".join(ScanReview.model_fields))
        .eq("workspace_id", workspace_id)
    )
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
        .select(",".join(ScanReview.model_fields))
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
            "head_sha,provider_run_id,run_attempt,workflow_path,authority,status,"
            "is_current_trusted,verdict"
        )
        .eq("workspace_id", workspace_id)
        .eq("id", scan_id)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def pending_deliveries(client: Any, repository_id: str) -> list[str]:
    rows = (
        client.table("scan_reviews")
        .select("id")
        .eq("repository_id", repository_id)
        .eq("github_state", "pending")
        .is_("superseded_at", "null")
        .limit(100)
        .execute()
        .data
    )
    return [row["id"] for row in rows]
