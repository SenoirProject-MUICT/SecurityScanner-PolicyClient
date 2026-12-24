"""The owner deletes a disconnected repository's history; members read who did, from an old link.

The database function checks the owner, the connection and the typed name again, under its locks.
"""

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import require_owner, require_reviewer_or_above
from policydesk_api.repositories import history_deletion as repository
from policydesk_api.schemas.history_deletion import HistoryDeletion, HistoryDeletionResult

_OWNER_ONLY = "Only the workspace owner can delete a repository's history."
_RPC_ERROR_STATUS = {"PT403": 403, "PT404": 404, "PT409": 409, "PT422": 422}


def delete_history(
    user: AuthenticatedUser, workspace_id: str, repository_id: str, name: str
) -> HistoryDeletionResult:
    require_owner(user.supabase, workspace_id, user.id, _OWNER_ONLY)
    try:
        row = repository.delete_history(user.supabase, workspace_id, repository_id, name)
    except APIError as error:
        status = _RPC_ERROR_STATUS.get(error.code or "")
        if status is None:
            raise
        raise HTTPException(status_code=status, detail=error.message) from error
    return HistoryDeletionResult.model_validate(row)


def find_deletion(
    user: AuthenticatedUser,
    workspace_id: str,
    *,
    repository_id: str | None = None,
    review_id: str | None = None,
) -> HistoryDeletion:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    row = (
        repository.find_repository_deletion(user.supabase, workspace_id, repository_id)
        if repository_id
        else repository.find_review_deletion(user.supabase, workspace_id, review_id)
    )
    if not row:
        raise HTTPException(status_code=404, detail="No history was deleted here.")
    return HistoryDeletion.model_validate(row)
