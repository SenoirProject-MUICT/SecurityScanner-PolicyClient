"""Workspace-scoped search over pull requests and security reviews.

Every active member may search pull requests. Security reviews are searched only for active
owners and security admins; reviewers get an empty ``reviews`` list so the response does not
reveal whether matching reviews exist.
"""

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import WRITE_ROLES, require_reviewer_or_above
from policydesk_api.core.rate_limit import get_search_limiter, reserve
from policydesk_api.core.validation import reject_nul_bytes
from policydesk_api.repositories import search as repository

MAX_QUERY_LENGTH = 100
MIN_TEXT_LENGTH = 2
MAX_RESULTS_PER_GROUP = 5
MAX_PR_NUMBER = 2_147_483_647
_PR_NUMBER_RE = re.compile(r"^#?([0-9]+)$")
_RATE_LIMIT_DETAIL = "Too many search requests. Try again in a minute."


@dataclass(frozen=True)
class ParsedQuery:
    pr_number: int | None
    text: str | None


def _validate_text(raw: str) -> str:
    try:
        reject_nul_bytes(raw)
        raw.encode("utf-8", "strict")
    except (ValueError, UnicodeEncodeError) as error:
        raise HTTPException(
            status_code=422, detail="Input contains an unsupported character."
        ) from error
    return raw.strip()


def parse_query(raw: str) -> ParsedQuery:
    """Normalize a search string into an optional PR number and optional title text."""
    cleaned = _validate_text(raw)
    if not cleaned:
        return ParsedQuery(pr_number=None, text=None)

    match = _PR_NUMBER_RE.match(cleaned)
    if match:
        digits = match.group(1)
        number = int(digits)
        valid_number = number if 1 <= number <= MAX_PR_NUMBER else None
        if valid_number is None and cleaned.startswith("#"):
            return ParsedQuery(pr_number=None, text=None)
        if valid_number is None:
            # Overflowing numeric text (for example a commit/build id) still searches titles.
            return ParsedQuery(
                pr_number=None, text=cleaned if len(cleaned) >= MIN_TEXT_LENGTH else None
            )
        if len(digits) == 1:
            # A single digit matches PR #n exactly instead of scanning every title containing it.
            return ParsedQuery(pr_number=valid_number, text=None)
        return ParsedQuery(pr_number=valid_number, text=cleaned)

    if len(cleaned) < MIN_TEXT_LENGTH:
        return ParsedQuery(pr_number=None, text=None)
    return ParsedQuery(pr_number=None, text=cleaned)


def _match_rank(
    *,
    pr_number: int | None,
    title: str | None,
    query: ParsedQuery,
) -> int:
    if query.pr_number is not None and pr_number == query.pr_number:
        return 0
    if query.text is None or not title:
        return 3
    needle = query.text.casefold()
    haystack = title.casefold()
    if haystack == needle:
        return 1
    if haystack.startswith(needle):
        return 2
    return 3


def _timestamp(value: str) -> float:
    return datetime.fromisoformat(value).timestamp()


def _desc_id(value: str) -> tuple[int, ...]:
    # Sort UUID/string IDs descending in a single tuple key alongside ascending rank.
    return tuple(-ord(ch) for ch in value)


def _live_title(row: dict[str, Any]) -> str | None:
    scan_run = row.get("scan_runs") or {}
    merge_request = scan_run.get("merge_requests") or {}
    return merge_request.get("title")


def _review_title(row: dict[str, Any]) -> str | None:
    return _live_title(row) or row.get("pr_title")


def _review_status(row: dict[str, Any]) -> str:
    if row.get("superseded_at") is not None:
        return "superseded"
    if row.get("decision") is not None:
        return "completed"
    return "open"


def _map_pull_request(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "repository_id": row["repository_id"],
        "repository_full_name": (row.get("repositories") or {}).get("full_name") or "",
        "number": row["number"],
        "title": row["title"],
        "state": row["state"],
        "is_draft": row["is_draft"],
        "updated_at": row["provider_updated_at"],
    }


def _map_review(row: dict[str, Any]) -> dict[str, Any]:
    repo = row.get("repositories") or {}
    return {
        "id": row["id"],
        "repository_id": row["repository_id"],
        "repository_full_name": repo.get("full_name") or "",
        "pr_number": row.get("pr_number"),
        "title": _review_title(row),
        "status": _review_status(row),
        "decision": row.get("decision"),
        "severity": row.get("severity"),
        "suggested_severity": row.get("suggested_severity"),
        "created_at": row["created_at"],
        "repository_disconnected_at": repo.get("disconnected_at"),
    }


def _search_pull_requests(
    client: Any, workspace_id: str, query: ParsedQuery
) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    if query.pr_number is not None:
        for row in repository.search_pull_requests_by_number(
            client, workspace_id, query.pr_number, limit=MAX_RESULTS_PER_GROUP
        ):
            seen.setdefault(row["id"], row)

    if query.text is not None:
        prefix_rows = repository.search_pull_requests_by_title(
            client, workspace_id, query.text, limit=MAX_RESULTS_PER_GROUP, prefix=True
        )
        for row in prefix_rows:
            seen.setdefault(row["id"], row)
        if len(prefix_rows) < MAX_RESULTS_PER_GROUP:
            for row in repository.search_pull_requests_by_title(
                client, workspace_id, query.text, limit=MAX_RESULTS_PER_GROUP, prefix=False
            ):
                seen.setdefault(row["id"], row)

    ordered = sorted(
        seen.values(),
        key=lambda row: (
            _match_rank(pr_number=row["number"], title=row["title"], query=query),
            -_timestamp(row["provider_updated_at"]),
            _desc_id(str(row["id"])),
        ),
    )
    return [_map_pull_request(row) for row in ordered[:MAX_RESULTS_PER_GROUP]]


def _search_reviews(client: Any, workspace_id: str, query: ParsedQuery) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    if query.pr_number is not None:
        for row in repository.search_reviews_by_number(
            client, workspace_id, query.pr_number, limit=MAX_RESULTS_PER_GROUP
        ):
            seen.setdefault(row["id"], row)

    if query.text is not None:
        needle = query.text.casefold()
        for row in repository.search_reviews_by_live_pr_title(
            client, workspace_id, query.text, limit=MAX_RESULTS_PER_GROUP
        ):
            seen.setdefault(row["id"], row)
        for row in repository.search_reviews_by_stored_title(
            client, workspace_id, query.text, limit=MAX_RESULTS_PER_GROUP
        ):
            # Ignore a stale kept title when the live PR was renamed after reconnecting.
            live = _live_title(row)
            if live and needle not in live.casefold():
                continue
            seen.setdefault(row["id"], row)

    ordered = sorted(
        seen.values(),
        key=lambda row: (
            _match_rank(pr_number=row.get("pr_number"), title=_review_title(row), query=query),
            -_timestamp(row["created_at"]),
            _desc_id(str(row["id"])),
        ),
    )
    return [_map_review(row) for row in ordered[:MAX_RESULTS_PER_GROUP]]


def search(user: AuthenticatedUser, workspace_id: str, raw_query: str) -> dict[str, Any]:
    membership = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    reserve(
        get_search_limiter(),
        f"{workspace_id}:{user.id}",
        get_settings().search_limit,
        _RATE_LIMIT_DETAIL,
    )
    query = parse_query(raw_query)
    if query.pr_number is None and query.text is None:
        return {"pull_requests": [], "reviews": []}

    pull_requests = _search_pull_requests(user.supabase, workspace_id, query)
    reviews = (
        _search_reviews(user.supabase, workspace_id, query)
        if membership["role"] in WRITE_ROLES
        else []
    )
    return {"pull_requests": pull_requests, "reviews": reviews}
