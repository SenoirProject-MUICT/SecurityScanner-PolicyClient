from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.audit_log import (
    AuditCategory,
    AuditCount,
    AuditEntry,
    AuditLogPage,
    AuditPeople,
)
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.services import audit_log as service

router = APIRouter(
    prefix="/workspaces/{workspace_id}/audit-log",
    tags=["audit log"],
    responses={
        403: {
            "model": ErrorResponse,
            "description": "The caller is not an active owner or security admin.",
        }
    },
)


def read_filters(
    actor_id: UUID | None = None,
    category: AuditCategory | None = None,
    action: Annotated[str | None, Query(max_length=64, pattern=r"^[a-z_]+\.[a-z_]+$")] = None,
    from_time: Annotated[
        AwareDatetime | None, Query(alias="from", description="From this time, inclusive.")
    ] = None,
    to_time: Annotated[
        AwareDatetime | None, Query(alias="to", description="Before this time.")
    ] = None,
    q: Annotated[
        str | None, Query(min_length=2, max_length=100, description="Part of the target's name.")
    ] = None,
) -> dict[str, str]:
    """The filters that were given, read the same way by the list and the download."""
    given = {
        "actor_id": actor_id,
        "category": category,
        "action": action,
        "from": from_time,
        "to": to_time,
        "q": q,
    }
    return {
        key: value.isoformat() if isinstance(value, datetime) else str(value)
        for key, value in given.items()
        if value is not None
    }


Filters = Annotated[dict[str, str], Depends(read_filters)]


@router.get("")
def list_audit_log(
    workspace_id: UUID,
    user: CurrentUser,
    filters: Filters,
    cursor: Annotated[str | None, Query(description="`next_cursor` of the previous page.")] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AuditLogPage:
    """Who changed what, newest first. A "started" entry is left out once its outcome exists."""
    return AuditLogPage.model_validate(
        service.list_entries(user, str(workspace_id), filters, cursor, limit)
    )


@router.get("/people")
def list_audit_people(workspace_id: UUID, user: CurrentUser) -> AuditPeople:
    """Everyone who has an entry, including people who have left."""
    return AuditPeople.model_validate(service.list_people(user, str(workspace_id)))


@router.get(
    "/count",
    responses={429: {"model": ErrorResponse, "description": "Too many counts. See `Retry-After`."}},
)
def count_audit_log(workspace_id: UUID, user: CurrentUser, filters: Filters) -> AuditCount:
    """How many entries the filters match, to show before a download."""
    return AuditCount.model_validate(service.count_entries(user, str(workspace_id), filters))


_DOWNLOAD_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "The CSV file.",
        "content": {"text/csv": {"schema": {"type": "string"}}},
    },
    409: {"model": ErrorResponse, "description": "Fewer entries could be read than were counted."},
    413: {"model": ErrorResponse, "description": "Too many entries match. Narrow the filters."},
    429: {
        "model": ErrorResponse,
        "description": "Too many downloads. `Retry-After` says when to try again.",
    },
}


@router.get("/download", responses=_DOWNLOAD_RESPONSES, response_model=None)
def download_audit_log(
    workspace_id: UUID, request: Request, user: CurrentUser, filters: Filters
) -> StreamingResponse:
    """The entries matching the filters as CSV. Downloads made in Zentra are recorded."""
    stream, size = service.start_download(
        user, str(workspace_id), filters, getattr(request.state, "request_id", None)
    )
    filename = f"zentra-audit-log-{datetime.now(UTC).date().isoformat()}.csv"
    return StreamingResponse(
        stream,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Length": str(size),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


# Last, so that the fixed paths above are not read as an entry ID.
@router.get(
    "/{entry_id}",
    responses={404: {"model": ErrorResponse, "description": "No such entry in this workspace."}},
)
def get_audit_entry(
    workspace_id: UUID, entry_id: Annotated[int, Path(ge=1, le=2**63 - 1)], user: CurrentUser
) -> AuditEntry:
    """One entry, for a link to it. A "started" entry that has finished answers with its outcome."""
    return AuditEntry.model_validate(service.get_entry(user, str(workspace_id), entry_id))
