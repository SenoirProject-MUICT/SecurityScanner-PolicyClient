from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.schemas.search import SearchResults
from policydesk_api.services import search as service

router = APIRouter(
    prefix="/workspaces/{workspace_id}",
    tags=["search"],
    responses={
        403: {
            "model": ErrorResponse,
            "description": "The caller is not an active member of this workspace.",
        },
        429: {
            "model": ErrorResponse,
            "description": "Too many search requests. See `Retry-After`.",
        },
    },
)


@router.get("/search")
def search_workspace(
    workspace_id: UUID,
    user: CurrentUser,
    q: Annotated[
        str,
        Query(
            max_length=service.MAX_QUERY_LENGTH,
            description=(
                "Plain text to match pull request titles or numbers and security review titles. "
                "Single digits and `#123` match pull request numbers. Text shorter than 2 "
                "characters (other than a number) returns empty groups."
            ),
        ),
    ] = "",
) -> SearchResults:
    """Search pull requests and, for owners and security admins, security reviews in one workspace.

    Reviewers receive an empty `reviews` list so the answer does not reveal whether matching
    reviews exist.
    """
    return SearchResults.model_validate(service.search(user, str(workspace_id), q))
