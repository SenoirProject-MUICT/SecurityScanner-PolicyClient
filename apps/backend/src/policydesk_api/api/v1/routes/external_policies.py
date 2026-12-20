from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query

from policydesk_api.api.dependencies import AuthenticatedUser, CurrentUser
from policydesk_api.schemas.policy import ErrorResponse, PolicyPageResponse, PolicyStatus
from policydesk_api.services import policies as service

router = APIRouter(prefix="/workspaces/{workspace_id}/policies", tags=["external"])


def get_external_policies_caller(user: CurrentUser) -> AuthenticatedUser:
    """Auth seam for external policy reads (workspace API keys coming in a follow-up PR)."""
    return user


ExternalPoliciesCaller = Annotated[AuthenticatedUser, Depends(get_external_policies_caller)]


@router.get(
    "",
    response_model=PolicyPageResponse,
    summary="List workspace policies (external consumers)",
    description=(
        "Paginated list of policies in a workspace for external tools and integrations. "
        "Pass `status=active` to return only enabled policies (excluding `draft`, `pending`, "
        "`rejected`, and `inactive`). Results are ordered by most recently updated first "
        "(`updatedAt DESC, id ASC`). Consumers enforcing date windows should also evaluate "
        "`effectiveFrom` and `effectiveUntil` in their own time zone.\n\n"
        "**Authentication (API keys coming; see follow-up):** currently reuses the workspace user "
        "Bearer token (`Authorization: Bearer <access_token>`) through `ExternalPoliciesCaller` "
        "and requires an active membership (Owner, Security admin, or Reviewer)."
    ),
    responses={
        400: {"model": ErrorResponse, "description": "Invalid workspace identifier format."},
        401: {"model": ErrorResponse, "description": "Missing, invalid, or expired Bearer token."},
        403: {
            "model": ErrorResponse,
            "description": "Caller is not an active member of the requested workspace.",
        },
    },
)
def list_workspace_policies(
    user: ExternalPoliciesCaller,
    workspace_id: Annotated[str, Path(min_length=1, description="Workspace identifier (UUID).")],
    status: Annotated[
        PolicyStatus | None,
        Query(
            description=(
                "Filter policies by workflow status. Use `active` to return only enabled policies."
            )
        ),
    ] = None,
    limit: Annotated[
        int, Query(ge=1, le=200, description="Maximum number of policies to return (1–200).")
    ] = 50,
    offset: Annotated[
        int, Query(ge=0, description="Zero-based index of the first policy to return.")
    ] = 0,
) -> dict:
    return service.list_policy_page(user, workspace_id, status=status, limit=limit, offset=offset)
