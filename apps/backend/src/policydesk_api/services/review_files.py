"""Reads one scanned file for the review page, straight from GitHub, for this request only.

File text is sensitive: it is returned to the caller and never stored. Nothing here logs file
paths, text, or exception messages. Text is returned only when its SHA-256 equals the hash the
scanner recorded; a file that changed since the scan is reported as changed, with no text.
"""

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubError,
    GitHubRateLimited,
)
from policydesk_api.integrations.github_contents import FileTooLarge
from policydesk_api.repositories import repository_integrations
from policydesk_api.repositories import scan_reviews as repository
from policydesk_api.services import github_cooldown
from policydesk_api.services.scan_reviews import _require_reviewer
from policydesk_api.services.training_capture import ContentsFor, github_contents, verify_file

# verify_file speaks the training-capture vocabulary; the review page says it in its own words.
_STATUS = {"stored": "verified", "mismatch": "changed"}


def _rate_limited(seconds: int) -> HTTPException:
    return HTTPException(
        status_code=429,
        detail="GitHub is limiting requests for this repository. Try again shortly.",
        headers={"Retry-After": str(max(1, seconds))},
    )


def _fetch(
    admin, scan: dict, workspace_id: str, path: str, sha256: str, contents_for: ContentsFor
) -> tuple[str, str | None]:
    """Return the status and the verified text (None unless verified)."""
    repo = repository_integrations.get_repository_row(admin, scan["repository_id"], workspace_id)
    if not repo or not repo.get("is_linked"):
        return "unavailable", None
    connection = repository_integrations.get_connection_row(
        admin, repo["connection_id"], workspace_id
    )
    if not connection or connection["status"] != "active":
        return "unavailable", None

    installation_id = connection["installation_id"]
    # Recorded by any process: the API's other GitHub reads or the training capture job.
    remaining = github_cooldown.remaining(installation_id)
    if remaining > 0:
        raise _rate_limited(remaining)
    try:
        content = contents_for(connection, repo).read(path, scan["head_sha"])
    except FileTooLarge:
        return "too_large", None
    except GitHubAccessDenied:
        return "unavailable", None
    except GitHubRateLimited as error:
        github_cooldown.start(installation_id, error.retry_after)
        raise _rate_limited(error.retry_after) from None
    except GitHubError:
        # GitHub's message is not passed on: it could contain repository details.
        raise HTTPException(status_code=502, detail="GitHub could not be reached.") from None
    status, text = verify_file(content, sha256)
    return _STATUS.get(status, status), text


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
        get_admin_client(), scan, workspace_id, path, sha256, contents_for or github_contents
    )
    return {
        "path": path,
        "scan_run_id": review["scan_run_id"],
        "head_sha": scan["head_sha"],
        "sha256": sha256,
        "status": status,
        "content": text,
        "findings": findings,
    }
