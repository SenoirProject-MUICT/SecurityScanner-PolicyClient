"""Workspace-scoped search over pull requests and security reviews.

Every active member may search pull requests. Security reviews are searched only for active
owners and security admins; reviewers get an empty ``reviews`` list so the response does not
reveal whether matching reviews exist.
"""

import re
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import WRITE_ROLES, require_reviewer_or_above
from policydesk_api.core.rate_limit import (
    get_search_concurrency_limiter,
    get_search_limiter,
    reserve,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.validation import reject_nul_bytes
from policydesk_api.repositories import search as repository

MAX_QUERY_LENGTH = 100
MIN_TEXT_LENGTH = 2
MAX_RESULTS_PER_GROUP = 5
MAX_PR_NUMBER = 2_147_483_647
_PR_NUMBER_RE = re.compile(r"^#?([0-9]+)$")
_RATE_LIMIT_DETAIL = "Too many search requests. Try again in a minute."
_CONCURRENCY_LIMIT_DETAIL = "Too many searches running at once. Try again in a moment."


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


def search(user: AuthenticatedUser, workspace_id: str, raw_query: str) -> dict[str, Any]:
    membership = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    settings = get_settings()
    with get_search_concurrency_limiter().acquire(
        user.id,
        settings.search_max_concurrent,
        _CONCURRENCY_LIMIT_DETAIL,
        retry_after=1,
    ):
        reserve(
            get_search_limiter(),
            f"{workspace_id}:{user.id}",
            settings.search_limit,
            _RATE_LIMIT_DETAIL,
        )
        query = parse_query(raw_query)
        if query.pr_number is None and query.text is None:
            return {"pull_requests": [], "reviews": []}

        return repository.search_workspace(
            get_admin_client(),
            workspace_id,
            include_reviews=membership["role"] in WRITE_ROLES,
            pr_number=query.pr_number,
            text=query.text,
            limit=MAX_RESULTS_PER_GROUP,
        )
