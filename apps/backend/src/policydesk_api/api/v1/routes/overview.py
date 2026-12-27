from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.overview import OverviewDates, OverviewNow
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.services import overview as service

router = APIRouter(
    prefix="/workspaces/{workspace_id}/overview",
    tags=["overview"],
    responses={
        403: {
            "model": ErrorResponse,
            "description": "The caller is not an active member of this workspace.",
        },
        429: {
            "model": ErrorResponse,
            "description": "Too many Overview requests. See `Retry-After`.",
        },
    },
)


@router.get("")
def get_overview(
    workspace_id: UUID,
    user: CurrentUser,
    time_zone: Annotated[
        str,
        Query(
            min_length=1,
            max_length=100,
            description="IANA time zone name used for the current week of policy end dates.",
        ),
    ] = "UTC",
) -> OverviewNow:
    """What needs attention now, saved scanner status and open-PR findings per repository, and
    reviews waiting by age. Leaves out sections the caller's role may not see. Never calls GitHub."""
    return service.get_overview_now(user, str(workspace_id), time_zone=time_zone)


@router.get(
    "/dates",
    responses={
        422: {
            "model": ErrorResponse,
            "description": "Invalid date range (must be from <= to, at most 366 days, valid IANA time zone).",
        }
    },
)
def get_overview_dates(
    workspace_id: UUID,
    user: CurrentUser,
    from_date: Annotated[
        str,
        Query(
            alias="from",
            min_length=10,
            max_length=10,
            description="Start calendar date (YYYY-MM-DD, inclusive) in `time_zone`.",
        ),
    ],
    to_date: Annotated[
        str,
        Query(
            alias="to",
            min_length=10,
            max_length=10,
            description="End calendar date (YYYY-MM-DD, inclusive) in `time_zone`.",
        ),
    ],
    time_zone: Annotated[
        str,
        Query(
            min_length=1,
            max_length=100,
            description="IANA time zone name used to split days and hours.",
        ),
    ],
) -> OverviewDates:
    """Scan counts, previous-period comparison, and important changes for a date range.
    Each commit counts once with its last finished trusted result; unconfirmed results are left out
    and counted separately."""
    return service.get_overview_dates(
        user,
        str(workspace_id),
        from_str=from_date,
        to_str=to_date,
        time_zone=time_zone,
    )
