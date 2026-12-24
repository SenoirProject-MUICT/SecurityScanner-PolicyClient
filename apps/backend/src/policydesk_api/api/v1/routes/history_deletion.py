from uuid import UUID

from fastapi import APIRouter

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.history_deletion import (
    HistoryDeletion,
    HistoryDeletionInput,
    HistoryDeletionResult,
)
from policydesk_api.services import history_deletion

router = APIRouter(tags=["repository history"])


@router.post("/repositories/{repository_id}/history/delete")
def delete_history(
    repository_id: UUID, payload: HistoryDeletionInput, user: CurrentUser, workspace_id: UUID
) -> HistoryDeletionResult:
    """Permanently deletes one disconnected repository's kept history. Owner only.

    Asking again answers 200 with already_deleted. 409 when the repository is connected again,
    422 when the typed name does not match.
    """
    return history_deletion.delete_history(
        user, str(workspace_id), str(repository_id), payload.name
    )


@router.get("/repositories/{repository_id}/history-deletion")
def repository_history_deletion(
    repository_id: UUID, user: CurrentUser, workspace_id: UUID
) -> HistoryDeletion:
    """Who deleted this repository's history and when; 404 when nobody did."""
    return history_deletion.find_deletion(
        user, str(workspace_id), repository_id=str(repository_id)
    )


@router.get("/scan-reviews/{review_id}/history-deletion")
def review_history_deletion(
    review_id: UUID, user: CurrentUser, workspace_id: UUID
) -> HistoryDeletion:
    """The same, for an old link to a review that went with its repository's history."""
    return history_deletion.find_deletion(user, str(workspace_id), review_id=str(review_id))
