from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.permissions import require_reviewer_or_above
from policydesk_api.schemas.policy import ErrorResponse, PolicyPageResponse, PolicyStatus
from policydesk_api.services import policies as service

MAX_OFFSET = 2**63 - 1

router = APIRouter(prefix="/workspaces/{workspace_id}/policies", tags=["external"])


def get_external_policies_reader(
    workspace_id: Annotated[str, Path(min_length=1, description="Workspace identifier (UUID).")],
    user: CurrentUser,
) -> Any:
    """Authorize external policy reads and return the DB client to query with.

    Auth seam: swap this dependency when workspace API keys land in a follow-up PR;
    ``services.policies.list_policy_page`` only depends on the returned DB client.
    """
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    return user.supabase


ExternalPoliciesClient = Annotated[Any, Depends(get_external_policies_reader)]


@router.get(
    "",
    response_model=PolicyPageResponse,
    summary="List workspace policies (external consumers)",
    description=(
        "Paginated list of policies in a workspace for external tools and integrations. "
        "`status` defaults to `active`, returning only currently **enabled and effective** "
        "policies (excluding `draft`, `pending`, `rejected`, `inactive`, scheduled policies "
        "with `effectiveFrom > on`, and expired policies with `effectiveUntil < on`). "
        "Effective date bounds are inclusive and default to UTC today; pass `on=YYYY-MM-DD` "
        "to evaluate against another calendar date. Results are ordered by most recently "
        "updated first (`updatedAt DESC, id ASC`).\n\n"
        "**Authentication (API keys coming; see follow-up):** currently reuses the workspace "
        "user Bearer token (`Authorization: Bearer <access_token>`) through "
        "`ExternalPoliciesClient` and requires an active membership (Owner, Security admin, "
        "or Reviewer)."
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
    workspace_id: Annotated[str, Path(min_length=1, description="Workspace identifier (UUID).")],
    client: ExternalPoliciesClient,
    status: Annotated[
        PolicyStatus,
        Query(
            description=(
                "Filter policies by workflow status. Defaults to `active` (enabled and "
                "currently effective policies only)."
            )
        ),
    ] = "active",
    on: Annotated[
        date | None,
        Query(
            description=(
                "Optional ISO date (`YYYY-MM-DD`) used to evaluate `effectiveFrom` and "
                "`effectiveUntil` inclusively when `status=active`. Defaults to UTC today."
            )
        ),
    ] = None,
    limit: Annotated[
        int, Query(ge=1, le=200, description="Maximum number of policies to return (1–200).")
    ] = 50,
    offset: Annotated[
        int,
        Query(
            ge=0,
            le=MAX_OFFSET,
            description="Zero-based index of the first policy to return (0 to 9223372036854775807).",
        ),
    ] = 0,
) -> dict:
    return service.list_policy_page(
        client,
        workspace_id,
        status=status,
        as_of=on.isoformat() if on else None,
        limit=limit,
        offset=offset,
    )
