from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import require_reviewer_or_above
from policydesk_api.core.validation import is_valid_uuid
from policydesk_api.repositories import repository_integrations as repository


def list_review_requests(
    user: AuthenticatedUser, workspace_id: str, repository_id: str | None, state: str
) -> list[dict]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    rows = repository.list_review_request_rows(
        user.supabase, workspace_id, repository_id, None if state == "all" else state
    )
    return [_map_review_request(row) for row in rows]


def count_review_requests(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> dict:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    merged = repository.count_merged_request_rows(user.supabase, workspace_id, connection_id)
    return {"merged": merged}


def get_review_request(
    user: AuthenticatedUser, workspace_id: str, request_id: str, *, include_files: bool = True
) -> dict:
    if not is_valid_uuid(request_id):
        raise HTTPException(
            status_code=404,
            detail="This review request could not be found. Refresh the page and try again.",
        )
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    row = repository.get_review_request_row(user.supabase, request_id, workspace_id)
    if not row:
        raise HTTPException(
            status_code=404,
            detail="This review request could not be found. Refresh the page and try again.",
        )
    files = (
        repository.list_request_file_rows(user.supabase, request_id, workspace_id)
        if include_files
        else []
    )
    return {
        **_map_review_request(row),
        "files": [_map_review_request_file(file) for file in files],
    }


def list_review_request_files(
    user: AuthenticatedUser, workspace_id: str, request_id: str
) -> list[dict]:
    if not is_valid_uuid(request_id):
        raise HTTPException(
            status_code=404,
            detail="This review request could not be found. Refresh the page and try again.",
        )
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    row = repository.get_review_request_row(user.supabase, request_id, workspace_id)
    if not row:
        raise HTTPException(
            status_code=404,
            detail="This review request could not be found. Refresh the page and try again.",
        )
    files = repository.list_request_file_rows(user.supabase, request_id, workspace_id)
    return [_map_review_request_file(file) for file in files]


def _map_review_request_file(file: dict) -> dict:
    return {
        "id": file["id"],
        "path": file["filename"],
        "previousPath": file.get("previous_filename"),
        "status": file["status"],
        "additions": file["additions"],
        "deletions": file["deletions"],
        "changes": file["changes"],
        "patch": file.get("patch"),
    }


def _map_review_request(row: dict) -> dict:
    summary = {key: row[f"files_{key}"] for key in ("added", "modified", "removed", "renamed")}
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "repositoryId": row["repository_id"],
        "repositoryFullName": (row.get("repositories") or {}).get("full_name") or "",
        "provider": row["provider"],
        "number": row["number"],
        "title": row["title"],
        "description": row.get("description") or "",
        "url": row["html_url"],
        "state": row["state"],
        "isDraft": row["is_draft"],
        "author": {"login": row["author_login"], "avatarUrl": row.get("author_avatar_url")},
        "sourceBranch": row["source_branch"],
        "targetBranch": row["target_branch"],
        "headSha": row["head_sha"],
        "baseSha": row["base_sha"],
        "fileSummary": {
            **summary,
            "additions": row["additions"],
            "deletions": row["deletions"],
            "total": sum(summary.values()),
        },
        "createdAt": row["provider_created_at"],
        "updatedAt": row["provider_updated_at"],
        "checksState": row.get("checks_state"),
        "closedAt": row.get("closed_at"),
        "mergedAt": row.get("merged_at"),
        "lastSyncedAt": row["last_synced_at"],
    }
