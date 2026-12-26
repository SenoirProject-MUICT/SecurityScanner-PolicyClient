from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import ValidationError

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.schemas.scan_reviews import Decision, RiskTypeKey, Severity
from policydesk_api.schemas.training import (
    DownloadFormat,
    TrainingDownloadList,
    TrainingExclusionInput,
    TrainingFile,
    TrainingFilters,
    TrainingRetentionInput,
    TrainingSampleDetail,
    TrainingSampleExclusion,
    TrainingSampleList,
    TrainingSettings,
    TrainingSummary,
)
from policydesk_api.services import training_data as service
from policydesk_api.services import training_formats as formats

router = APIRouter(
    prefix="/workspaces/{workspace_id}",
    tags=["training data"],
    responses={
        403: {
            "model": ErrorResponse,
            "description": "The caller does not have the required workspace role.",
        }
    },
)
_NOT_FOUND: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "The training sample was not found."}
}


@router.get("/training-settings")
def get_training_settings(workspace_id: UUID, user: CurrentUser) -> TrainingSettings:
    """Read how long file text of training samples is kept (null keeps it forever)."""
    return TrainingSettings.model_validate(service.get_settings(user, str(workspace_id)))


@router.put("/training-settings")
def set_training_settings(
    workspace_id: UUID, payload: TrainingRetentionInput, user: CurrentUser
) -> TrainingSettings:
    """Owner only. Past the limit, file text is deleted; labels and scanner output are kept."""
    return TrainingSettings.model_validate(
        service.set_retention(user, str(workspace_id), payload.retention_days)
    )


@router.put("/training-samples/{sample_id}/exclusion", responses=_NOT_FOUND)
def set_training_sample_exclusion(
    workspace_id: UUID, sample_id: UUID, payload: TrainingExclusionInput, user: CurrentUser
) -> TrainingSampleExclusion:
    """Exclude a sample from training exports, or include it again. Security admins and owners."""
    return TrainingSampleExclusion.model_validate(
        service.set_excluded(user, str(workspace_id), str(sample_id), payload.excluded)
    )


def read_filters(
    decision: Decision | None = None,
    risk_type: RiskTypeKey | None = None,
    severity: Severity | None = None,
    disagreements_only: bool = False,
    repository_id: UUID | None = None,
    reviewer_id: UUID | None = None,
    from_date: Annotated[date | None, Query(description="First day, UTC, inclusive.")] = None,
    to_date: Annotated[date | None, Query(description="Last day, UTC, inclusive.")] = None,
) -> TrainingFilters:
    """The on-screen filters, read the same way by the list, the summary and every download."""
    try:
        return TrainingFilters(
            decision=decision,
            risk_type=risk_type,
            severity=severity,
            disagreements_only=disagreements_only,
            repository_id=repository_id,
            reviewer_id=reviewer_id,
            from_date=from_date,
            to_date=to_date,
        )
    except ValidationError as error:
        raise HTTPException(status_code=422, detail=error.errors()[0]["msg"]) from error


Filters = Annotated[TrainingFilters, Depends(read_filters)]
Cursor = Annotated[str | None, Query(description="`next_cursor` of the previous page.")]
PageSize = Annotated[int, Query(ge=1, le=100)]


@router.get("/training-samples")
def list_training_samples(
    workspace_id: UUID,
    user: CurrentUser,
    filters: Filters,
    cursor: Cursor = None,
    limit: PageSize = 50,
) -> TrainingSampleList:
    """Samples newest decision first, narrowed by the filters. Security admins and owners."""
    return TrainingSampleList.model_validate(
        service.list_samples(user, str(workspace_id), filters, cursor, limit)
    )


@router.get("/training-samples/summary")
def get_training_summary(
    workspace_id: UUID, user: CurrentUser, filters: Filters
) -> TrainingSummary:
    """Totals for the same filters as the list: safe vs risky, disagreements, top risk types."""
    return TrainingSummary.model_validate(service.summary(user, str(workspace_id), filters))


@router.get("/training-samples/{sample_id}", responses=_NOT_FOUND)
def get_training_sample(
    workspace_id: UUID, sample_id: UUID, user: CurrentUser
) -> TrainingSampleDetail:
    """One sample: file text (invisible characters shown), scanner result by line, answer, history."""
    return TrainingSampleDetail.model_validate(
        service.get_sample(user, str(workspace_id), str(sample_id))
    )


@router.get("/training-samples/{sample_id}/files/{file_id}", responses=_NOT_FOUND)
def get_training_file(
    workspace_id: UUID, sample_id: UUID, file_id: UUID, user: CurrentUser
) -> TrainingFile:
    """One file of a sample with its text, for files the sample answer left out for size."""
    return TrainingFile.model_validate(
        service.get_file(user, str(workspace_id), str(sample_id), str(file_id))
    )


@router.get("/training-downloads")
def list_training_downloads(
    workspace_id: UUID, user: CurrentUser, cursor: Cursor = None, limit: PageSize = 50
) -> TrainingDownloadList:
    """Download history, newest first: who downloaded what, with which filters."""
    return TrainingDownloadList.model_validate(
        service.list_downloads(user, str(workspace_id), cursor, limit)
    )


_DOWNLOAD_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "The file, streamed. Fine-tuning formats leave out excluded and "
        "incomplete samples.",
        "content": {
            "application/x-ndjson": {"schema": {"type": "string"}},
            "text/csv": {"schema": {"type": "string"}},
        },
    },
    413: {"model": ErrorResponse, "description": "Too many samples match. Narrow the filters."},
    429: {
        "model": ErrorResponse,
        "description": "Too many downloads. `Retry-After` says when to try again.",
    },
}


@router.get("/training-data/download", responses=_DOWNLOAD_RESPONSES, response_model=None)
def download_training_data(
    workspace_id: UUID,
    user: CurrentUser,
    filters: Filters,
    format: Annotated[
        DownloadFormat, Query(description="Defaults to chat `messages` JSONL.")
    ] = "messages",
) -> StreamingResponse:
    """Download training data in one format with the on-screen filters. Every download is logged."""
    download = service.start_download(user, str(workspace_id), format, filters)
    spec = formats.FORMATS[format]
    return StreamingResponse(
        download.stream,
        media_type=spec.content_type,
        headers={
            "Content-Disposition": (
                f'attachment; filename="{formats.filename(format, service.download_day())}"'
            ),
            "Cache-Control": "no-store",
            "Content-Length": str(download.size),
            "X-Content-Type-Options": "nosniff",
        },
    )
