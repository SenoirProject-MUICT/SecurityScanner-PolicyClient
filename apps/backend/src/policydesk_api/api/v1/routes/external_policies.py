from dataclasses import dataclass
from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Path, Query, Request
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.api_key_auth import ApiKeyPrincipal, log_key_use, require_api_key
from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.openapi_security import user_session, workspace_api_key
from policydesk_api.core import api_keys as keys
from policydesk_api.core.permissions import require_reviewer_or_above
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.schemas.policy import (
    ErrorResponse,
    PolicyPageResponse,
    PolicySeverity,
    PolicyStatus,
)
from policydesk_api.services import policies as service

MAX_OFFSET = 2**63 - 1
# A key only reads policies a person has approved: never drafts, pending or rejected ones.
KEY_READABLE_STATUSES = frozenset({"active", "inactive"})
KEY_STATUS_REFUSED = "API keys can read active and inactive policies only."

router = APIRouter(
    prefix="/workspaces/{workspace_id}/policies",
    tags=["external"],
    dependencies=[Depends(workspace_api_key), Depends(user_session)],
)

_authenticate_key = require_api_key(
    keys.SCOPE_POLICIES_READ, limit_setting="api_key_requests_per_minute"
)


@dataclass(frozen=True)
class PolicyReader:
    """Who is reading and how to query for them.

    A signed-in member reads through their own Supabase client, so row level security applies.
    A key reads through the service-role client, which bypasses it: ``workspace_id`` is then the
    key's own workspace and every query must use it (not the raw URL value)."""

    client: Any
    workspace_id: str
    api_key: ApiKeyPrincipal | None = None


async def get_external_policies_reader(
    request: Request,
    background_tasks: BackgroundTasks,
    workspace_id: Annotated[str, Path(min_length=1, description="Workspace identifier (UUID).")],
    authorization: Annotated[str | None, Header()] = None,
) -> PolicyReader:
    """Authorize an external policy read and return who is reading.

    A bearer value shaped like a workspace key goes through ``require_api_key``; anything else is
    a user session and goes through the member check, exactly as before keys existed."""
    scheme, _, presented = (authorization or "").partition(" ")
    if scheme.lower() == "bearer" and keys.looks_like_key(presented.strip()):
        principal = await _authenticate_key(request, background_tasks, authorization)
        return PolicyReader(get_admin_client(), principal.workspace_id, principal)
    user = await run_in_threadpool(get_current_user, request, authorization)
    await run_in_threadpool(require_reviewer_or_above, user.supabase, workspace_id, user.id)
    return PolicyReader(user.supabase, workspace_id)


ExternalPoliciesReader = Annotated[PolicyReader, Depends(get_external_policies_reader)]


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
        "**Authentication:** either a workspace API key with the `policies:read` scope "
        "(`Authorization: Bearer pdk_live_...`, HTTPS only) or the signed-in user's Bearer token "
        "(an active Owner, Security admin or Reviewer). A key can read `active` and `inactive` "
        "policies only (`403` for `draft`, `pending` and `rejected`), is limited to its own "
        "workspace, receives no person data (`ownerId` and `createdBy` are empty, `submittedBy` is "
        "null, no avatar) and may make a limited number of requests per minute (default 120; `429` "
        "with `Retry-After`). To get every policy in one call, scanners use "
        "`GET /scanner/policies` (or `GET /workspaces/{workspace_id}/scanner/policies`) instead."
    ),
    responses={
        400: {
            "model": ErrorResponse,
            "description": "Invalid workspace identifier format, or a key sent over plain HTTP.",
        },
        401: {
            "model": ErrorResponse,
            "description": "Missing, invalid, or expired Bearer token or API key.",
        },
        403: {
            "model": ErrorResponse,
            "description": (
                "Caller is not an active member of the requested workspace; or the API key "
                "lacks `policies:read`, belongs to another workspace, or asked for a status "
                "other than `active` or `inactive`."
            ),
        },
        429: {
            "model": ErrorResponse,
            "description": "Too many requests for this API key.",
            "headers": {
                "Retry-After": {
                    "description": "Seconds to wait before trying again.",
                    "schema": {"type": "integer"},
                }
            },
        },
    },
)
def list_workspace_policies(
    request: Request,
    workspace_id: Annotated[str, Path(min_length=1, description="Workspace identifier (UUID).")],
    reader: ExternalPoliciesReader,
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
    severity: Annotated[
        PolicySeverity | None,
        Query(
            description=(
                "Optional severity filter (`low`, `medium` or `high`). Omit it to return "
                "every policy matching the other filters."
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
    if reader.api_key is not None and status not in KEY_READABLE_STATUSES:
        raise HTTPException(status_code=403, detail=KEY_STATUS_REFUSED)
    page = service.list_policy_page(
        reader.client,
        reader.workspace_id,
        status=status,
        as_of=on.isoformat() if on else None,
        severity=severity,
        limit=limit,
        offset=offset,
        include_people=reader.api_key is None,
    )
    if reader.api_key is not None:
        log_key_use(request, reader.api_key, "policies", 200, len(page["items"]))
    return page
