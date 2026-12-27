"""Reads for workspace-scoped search over pull requests and security reviews.

Every query runs with the caller's Supabase client so row-level security applies on top of
the service's explicit role checks. No PostgREST filter strings (``or_`` / ``and_``) are built
from user input; every search term is escaped and passed to a typed column filter.
"""

import re
from typing import Any

_PR_COLUMNS = "id,repository_id,number,title,state,is_draft,provider_updated_at"
_REVIEW_COLUMNS = (
    "id,repository_id,pr_number,pr_title,decision,severity,suggested_severity,"
    "superseded_at,created_at"
)
_LIVE_RUN = "scan_runs!scan_reviews_scan_run_id_fkey"
_LIVE_RUN_FILTER_PATH = "scan_runs.merge_requests.title"
_POSIX_META_RE = re.compile(r"([\\.^$|?*+()\[\]{}])")


def escape_ilike(text: str) -> str:
    """Escape LIKE/ILIKE wildcard characters so text is matched literally."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def escape_posix_regex(text: str) -> str:
    """Escape POSIX ERE metacharacters so ``imatch`` matches plain literal text."""
    return _POSIX_META_RE.sub(r"\\\1", text)


def _apply_title_match(query: Any, column: str, text: str, *, prefix: bool = False) -> Any:
    if "*" in text:
        # PostgREST rewrites ``*`` to ``%`` in ``like``/``ilike`` even when escaped; ``imatch``
        # leaves ``\*`` literal so a search for ``a*b`` never acts as a wildcard.
        pattern = escape_posix_regex(text)
        return query.filter(column, "imatch", f"^{pattern}" if prefix else pattern)
    escaped = escape_ilike(text)
    return query.ilike(column, f"{escaped}%" if prefix else f"%{escaped}%")


def search_pull_requests_by_number(
    client: Any, workspace_id: str, number: int, *, limit: int
) -> list[dict]:
    return (
        client.table("merge_requests")
        .select(f"{_PR_COLUMNS},repositories(full_name)")
        .eq("workspace_id", workspace_id)
        .eq("number", number)
        .order("provider_updated_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )


def search_pull_requests_by_title(
    client: Any,
    workspace_id: str,
    text: str,
    *,
    limit: int,
    prefix: bool = False,
) -> list[dict]:
    query = (
        client.table("merge_requests")
        .select(f"{_PR_COLUMNS},repositories(full_name)")
        .eq("workspace_id", workspace_id)
    )
    return (
        _apply_title_match(query, "title", text, prefix=prefix)
        .order("provider_updated_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )


def search_reviews_by_number(
    client: Any, workspace_id: str, number: int, *, limit: int
) -> list[dict]:
    return (
        client.table("scan_reviews")
        .select(
            f"{_REVIEW_COLUMNS},repositories(full_name,disconnected_at),"
            f"{_LIVE_RUN}(merge_requests(title))"
        )
        .eq("workspace_id", workspace_id)
        .eq("pr_number", number)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )


def search_reviews_by_stored_title(
    client: Any, workspace_id: str, text: str, *, limit: int
) -> list[dict]:
    """Match kept ``pr_title`` rows (for disconnected or unticked repositories)."""
    query = (
        client.table("scan_reviews")
        .select(
            f"{_REVIEW_COLUMNS},repositories(full_name,disconnected_at),"
            f"{_LIVE_RUN}(merge_requests(title))"
        )
        .eq("workspace_id", workspace_id)
    )
    return (
        _apply_title_match(query, "pr_title", text)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )


def search_reviews_by_live_pr_title(
    client: Any, workspace_id: str, text: str, *, limit: int
) -> list[dict]:
    """Match reviews whose linked live pull request title contains ``text``."""
    query = (
        client.table("scan_reviews")
        .select(
            f"{_REVIEW_COLUMNS},repositories(full_name,disconnected_at),"
            f"{_LIVE_RUN}!inner(merge_requests!inner(title))"
        )
        .eq("workspace_id", workspace_id)
    )
    return (
        _apply_title_match(query, _LIVE_RUN_FILTER_PATH, text)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )
