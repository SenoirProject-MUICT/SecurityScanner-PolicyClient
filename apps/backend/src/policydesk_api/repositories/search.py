"""Single-RPC read for workspace-scoped search over pull requests and security reviews.

The underlying Postgres function ``public.search_workspace`` is service-only with a fixed
``search_path``. The caller verifies active workspace membership first and sets
``include_reviews`` only for active owners and security admins.
"""

from typing import Any


def search_workspace(
    admin: Any,
    workspace_id: str,
    *,
    include_reviews: bool,
    pr_number: int | None,
    text: str | None,
    limit: int,
) -> dict[str, Any]:
    result = admin.rpc(
        "search_workspace",
        {
            "p_workspace_id": workspace_id,
            "p_include_reviews": include_reviews,
            "p_pr_number": pr_number,
            "p_text": text,
            "p_limit": limit,
        },
    ).execute()
    data = result.data or {}
    return {
        "pull_requests": data.get("pull_requests") or [],
        "reviews": data.get("reviews") or [],
    }
