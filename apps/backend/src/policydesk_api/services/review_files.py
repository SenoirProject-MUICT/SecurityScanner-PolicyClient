"""Reads one scanned file for the review page, straight from GitHub, for this request only.

File text is sensitive: it is returned to the caller and never stored. Nothing here logs file
paths, text, or exception messages. Text is returned only when its SHA-256 equals the hash the
scanner recorded; a file that changed since the scan is reported as changed, with no text.
"""

import threading
import time
from collections import OrderedDict

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import GitHubAccessDenied
from policydesk_api.integrations.github_contents import FileTooLarge
from policydesk_api.repositories import repository_integrations
from policydesk_api.repositories import scan_reviews as repository
from policydesk_api.services.pull_request_checks import scanner_read
from policydesk_api.services.scan_reviews import _require_reviewer
from policydesk_api.services.scanner_status import actions_for
from policydesk_api.services.training_capture import ContentsFor, github_contents, verify_file
from policydesk_api.services.training_text import make_visible

# verify_file speaks the training-capture vocabulary; the review page says it in its own words.
_STATUS = {"stored": "verified", "mismatch": "changed"}


# A short-lived memory of what GitHub returned, so reopening a file does not spend the
# installation's quota again. It is per process, holds a few files, and is only consulted after
# the caller has been authorised. The key names the repository, the commit, the path and the
# recorded hash, so a result can never answer for anything else.
CACHE_SECONDS = 60
CACHE_ENTRIES = 16
_cache: OrderedDict[tuple, tuple[float, str, str | None]] = OrderedDict()
_cache_lock = threading.Lock()
_clock = time.monotonic


def clear_cache() -> None:
    with _cache_lock:
        _cache.clear()


def cached_files() -> int:
    with _cache_lock:
        return len(_cache)


def _cached(key: tuple) -> tuple[str, str | None] | None:
    with _cache_lock:
        entry = _cache.get(key)
        if entry is None:
            return None
        if entry[0] <= _clock():
            del _cache[key]
            return None
        _cache.move_to_end(key)
        return entry[1], entry[2]


def _remember(key: tuple, status: str, text: str | None) -> None:
    with _cache_lock:
        _cache[key] = (_clock() + CACHE_SECONDS, status, text)
        _cache.move_to_end(key)
        while len(_cache) > CACHE_ENTRIES:
            _cache.popitem(last=False)


def _fetch(
    admin,
    scan: dict,
    workspace_id: str,
    review_id: str,
    path: str,
    sha256: str,
    contents_for: ContentsFor,
) -> tuple[str, str | None]:
    """Return the status and the verified text (None unless verified)."""
    repo = repository_integrations.get_repository_row(admin, scan["repository_id"], workspace_id)
    if not repo or not repo.get("is_linked"):
        return "unavailable", None
    connection = repository_integrations.get_connection_row(
        admin, repo["connection_id"], workspace_id
    )
    if not repository_integrations.is_connection_usable(connection):
        return "unavailable", None

    key = (scan["repository_id"], scan["head_sha"], path, sha256)
    if (hit := _cached(key)) is not None:
        return hit

    # The scanner's read budget: the installation's shared cooldown (rate limits become 429 with
    # Retry-After and start it), one read per file at a time, a per-installation flight limit and
    # the global thread budget. GitHub failures other than the cases below become a generic 502.
    with scanner_read(actions_for(connection, repo), ("review-file", review_id, path)):
        # Handled inside the budget, which would turn them into a 502.
        try:
            content = contents_for(connection, repo).read(path, scan["head_sha"])
        except FileTooLarge:
            _remember(key, "too_large", None)
            return "too_large", None
        except GitHubAccessDenied:
            return "unavailable", None
    status, text = verify_file(content, sha256)
    status = _STATUS.get(status, status)
    _remember(key, status, text)
    return status, text


def read_review_file(
    user: AuthenticatedUser,
    workspace_id: str,
    review_id: str,
    path: str,
    *,
    contents_for: ContentsFor | None = None,
) -> dict:
    _require_reviewer(user, workspace_id)
    review = repository.get_review(user.supabase, workspace_id, review_id)
    if review is None:
        raise HTTPException(status_code=404, detail="Scan review not found.")
    scan = repository.get_scan(user.supabase, workspace_id, review["scan_run_id"])
    # Only a path the scanner recorded can be read: the request never names an arbitrary file.
    sha256 = (
        repository.get_scan_file_hash(user.supabase, review["scan_run_id"], path) if scan else None
    )
    if scan is None or sha256 is None:
        raise HTTPException(status_code=404, detail="File not found in this scan.")
    findings = repository.list_file_findings(user.supabase, review["scan_run_id"], path)
    status, text = _fetch(
        get_admin_client(),
        scan,
        workspace_id,
        review_id,
        path,
        sha256,
        contents_for or github_contents,
    )
    shown = make_visible(text) if text is not None else None
    return {
        "path": path,
        "scan_run_id": review["scan_run_id"],
        "head_sha": scan["head_sha"],
        "sha256": sha256,
        "status": status,
        "content": shown.text if shown else None,
        "invisible_count": shown.invisible_count if shown else 0,
        "hidden_text": shown.hidden_text if shown else None,
        "findings": [{**f, "message": make_visible(f["message"]).text} for f in findings],
    }
