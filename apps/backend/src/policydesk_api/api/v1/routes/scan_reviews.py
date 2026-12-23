from typing import Any
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Query, Response
from pydantic import BaseModel

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.counts import ScanReviewCounts
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.schemas.scan_reviews import (
    ReviewAssigneeInput,
    ReviewDecisionInput,
    ReviewFile,
    ReviewStatus,
    RiskTypeCatalogue,
    RiskTypeInput,
    RiskTypeKey,
    ScanReview,
    ScanReviewApproval,
    ScanReviewEvent,
    ScanReviewSettings,
)
from policydesk_api.services import review_files, scan_review_delivery
from policydesk_api.services import scan_reviews as service


class ReviewValidationError(BaseModel):
    detail: str | list[dict]


router = APIRouter(
    prefix="/workspaces/{workspace_id}",
    tags=["scan reviews"],
    responses={
        403: {
            "model": ErrorResponse,
            "description": "The caller does not have the required workspace role.",
        }
    },
)
_NOT_FOUND: dict[int | str, dict[str, Any]] = {
    404: {
        "model": ErrorResponse,
        "description": "The requested review, risk type, or version was not found.",
    }
}
_REVIEW_WRITE_ERRORS: dict[int | str, dict[str, Any]] = {
    **_NOT_FOUND,
    409: {"model": ErrorResponse, "description": "The review changed or is closed to this action."},
    422: {
        "model": ReviewValidationError,
        "description": "Validation failed or a selected reviewer or risk type is unavailable.",
    },
}


@router.get("/scan-reviews")
def list_scan_reviews(
    workspace_id: UUID,
    user: CurrentUser,
    status: ReviewStatus | None = None,
    repository_id: UUID | None = None,
    pr_number: int | None = Query(None, ge=1),
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
) -> list[ScanReview]:
    """List the workspace review queue and its historical reviews."""
    rows = service.list_reviews(
        user,
        str(workspace_id),
        status=status,
        repository_id=str(repository_id) if repository_id else None,
        pr_number=pr_number,
        offset=offset,
        limit=limit,
    )
    return [ScanReview.model_validate(row) for row in rows]


@router.get("/scan-reviews/counts")
def count_scan_reviews(workspace_id: UUID, user: CurrentUser) -> ScanReviewCounts:
    """Count the finished reviews in the workspace."""
    return ScanReviewCounts.model_validate(service.count_reviews(user, str(workspace_id)))


@router.get("/scan-reviews/{review_id}", responses=_NOT_FOUND)
def get_scan_review(workspace_id: UUID, review_id: UUID, user: CurrentUser) -> ScanReview:
    """Read the review and IDs of the current scan and the scan that was decided."""
    return ScanReview.model_validate(service.get_review(user, str(workspace_id), str(review_id)))


@router.get("/scan-reviews/{review_id}/events", responses=_NOT_FOUND)
def list_scan_review_events(
    workspace_id: UUID,
    review_id: UUID,
    user: CurrentUser,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
) -> list[ScanReviewEvent]:
    """Read assignment and decision history in event order."""
    return [
        ScanReviewEvent.model_validate(row)
        for row in service.list_events(user, str(workspace_id), str(review_id), offset, limit)
    ]


@router.get(
    "/scan-reviews/{review_id}/file",
    responses={
        **_NOT_FOUND,
        429: {
            "model": ErrorResponse,
            "description": "GitHub is rate limiting this repository. See the Retry-After header.",
        },
        502: {"model": ErrorResponse, "description": "GitHub could not be reached."},
    },
)
def read_scan_review_file(
    workspace_id: UUID,
    review_id: UUID,
    user: CurrentUser,
    response: Response,
    path: str = Query(
        min_length=1,
        max_length=4096,
        description="A file path recorded by the review's scan, as listed by the scan's files.",
    ),
) -> ReviewFile:
    """Read a scanned file at the scan's commit, with the scanner's findings for it.

    The text is fetched from GitHub for this request and never stored. It is returned only when
    its SHA-256 matches the scan's record; otherwise `status` says why there is no text.
    """
    response.headers["Cache-Control"] = "no-store"
    return ReviewFile.model_validate(
        review_files.read_review_file(user, str(workspace_id), str(review_id), path)
    )


@router.post("/scan-reviews/{review_id}/take", responses=_REVIEW_WRITE_ERRORS)
def take_scan_review(workspace_id: UUID, review_id: UUID, user: CurrentUser) -> ScanReview:
    """Assign an open review to the signed-in security admin or owner."""
    return ScanReview.model_validate(service.assign(user, str(workspace_id), str(review_id), None))


@router.put("/scan-reviews/{review_id}/assignee", responses=_REVIEW_WRITE_ERRORS)
def set_scan_review_assignee(
    workspace_id: UUID, review_id: UUID, payload: ReviewAssigneeInput, user: CurrentUser
) -> ScanReview:
    """Reassign an open review to an active security admin or owner."""
    return ScanReview.model_validate(
        service.assign(user, str(workspace_id), str(review_id), str(payload.user_id))
    )


@router.put("/scan-reviews/{review_id}/decision", responses=_REVIEW_WRITE_ERRORS)
def save_scan_review_decision(
    workspace_id: UUID,
    review_id: UUID,
    payload: ReviewDecisionInput,
    user: CurrentUser,
    background: BackgroundTasks,
) -> ScanReview:
    """Complete a review or edit its decision using the displayed revision.

    The decision is recorded first. Sending it to GitHub happens after the answer; follow it in
    `github_state`.
    """
    review = ScanReview.model_validate(
        service.save_decision(
            user, str(workspace_id), str(review_id), payload.model_dump(mode="json")
        )
    )
    background.add_task(scan_review_delivery.deliver, str(review.id))
    return review


@router.post("/scan-reviews/{review_id}/github", responses=_REVIEW_WRITE_ERRORS)
def send_scan_review_to_github(
    workspace_id: UUID, review_id: UUID, user: CurrentUser, background: BackgroundTasks
) -> ScanReview:
    """Try sending the recorded decision to GitHub again. Safe to repeat."""
    review = ScanReview.model_validate(service.send_again(user, str(workspace_id), str(review_id)))
    background.add_task(scan_review_delivery.deliver, str(review.id))
    return review


@router.get("/scan-reviews/{review_id}/approval", responses=_NOT_FOUND)
def get_scan_review_approval(
    workspace_id: UUID, review_id: UUID, user: CurrentUser
) -> ScanReviewApproval:
    """Whether the caller may mark this review safe. A pull request's author may not."""
    return ScanReviewApproval.model_validate(
        service.approval(user, str(workspace_id), str(review_id))
    )


@router.get("/scan-review-settings")
def get_scan_review_settings(workspace_id: UUID, user: CurrentUser) -> ScanReviewSettings:
    """Read the workspace's review settings."""
    return ScanReviewSettings.model_validate(service.get_settings(user, str(workspace_id)))


@router.put("/scan-review-settings")
def save_scan_review_settings(
    workspace_id: UUID, payload: ScanReviewSettings, user: CurrentUser
) -> ScanReviewSettings:
    """Change the workspace's review settings. Only the workspace owner may."""
    return ScanReviewSettings.model_validate(
        service.save_settings(user, str(workspace_id), payload.allow_self_approval)
    )


@router.get("/scan-risk-types", responses=_NOT_FOUND)
def list_scan_risk_types(
    workspace_id: UUID, user: CurrentUser, version: int | None = Query(None, ge=1)
) -> RiskTypeCatalogue:
    """List the catalogue with removed types, or its active types at a specific version."""
    return RiskTypeCatalogue.model_validate(
        service.list_risk_types(user, str(workspace_id), version)
    )


@router.post(
    "/scan-risk-types",
    status_code=201,
    responses={
        409: {"model": ErrorResponse, "description": "The key was already used in this workspace."}
    },
)
def add_scan_risk_type(
    workspace_id: UUID, payload: RiskTypeInput, user: CurrentUser
) -> RiskTypeCatalogue:
    """Add a risk type with a permanent workspace-scoped key."""
    return RiskTypeCatalogue.model_validate(
        service.change_risk_type(user, str(workspace_id), payload.key, payload)
    )


@router.delete("/scan-risk-types/{key}", responses=_NOT_FOUND)
def remove_scan_risk_type(
    workspace_id: UUID, key: RiskTypeKey, user: CurrentUser
) -> RiskTypeCatalogue:
    """Retire a risk type while preserving its key and definition on prior reviews."""
    return RiskTypeCatalogue.model_validate(
        service.change_risk_type(user, str(workspace_id), key, None)
    )
