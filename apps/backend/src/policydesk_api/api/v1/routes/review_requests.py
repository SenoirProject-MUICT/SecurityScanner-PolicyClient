from typing import Literal
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Query

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.counts import ReviewRequestCounts
from policydesk_api.schemas.repository import MergeInput, ScanAgainInput, ScanAgainResult
from policydesk_api.services import pull_requests, scan_reconciliation, scan_rerun
from policydesk_api.services import review_requests as service

router = APIRouter(prefix="/review-requests", tags=["review requests"])


@router.get("")
def list_review_requests(
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
    repository_id: str | None = None,
    state: Literal["open", "closed", "merged", "all"] = "open",
) -> list[dict]:
    return service.list_review_requests(user, workspace_id, repository_id, state)


@router.get("/counts")
def count_review_requests(
    user: CurrentUser, connection_id: UUID, workspace_id: str = Query(min_length=1)
) -> ReviewRequestCounts:
    """Count the merged pull requests of one connection's linked repositories."""
    counts = service.count_review_requests(user, workspace_id, str(connection_id))
    return ReviewRequestCounts.model_validate(counts)


@router.get("/{request_id}")
def get_review_request(
    request_id: str,
    user: CurrentUser,
    background_tasks: BackgroundTasks,
    workspace_id: str = Query(min_length=1),
    include_files: bool = True,
) -> dict:
    result = service.get_review_request(user, workspace_id, request_id, include_files=include_files)
    background_tasks.add_task(
        scan_reconciliation.reconcile_pr,
        workspace_id,
        result["repositoryId"],
        result["number"],
        result["headSha"],
    )
    return result


@router.get("/{request_id}/files")
def list_review_request_files(
    request_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> list[dict]:
    return service.list_review_request_files(user, workspace_id, request_id)


@router.get("/{request_id}/status")
def get_pull_request_status(
    request_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return pull_requests.get_status(user, workspace_id, request_id)


@router.post("/{request_id}/merge")
def merge_pull_request(
    request_id: str, payload: MergeInput, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return pull_requests.merge(user, workspace_id, request_id, payload)


@router.post(
    "/{request_id}/scan-again",
    status_code=202,
    response_model=ScanAgainResult,
    responses={
        409: {"description": "The rerun was refused, including if the confirmed commit changed."}
    },
)
def scan_pull_request_again(
    request_id: str,
    payload: ScanAgainInput,
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
) -> dict:
    """Ask GitHub to run the latest scan of the confirmed commit again."""
    return scan_rerun.scan_again(user, workspace_id, request_id, payload.head_sha)


@router.post("/{request_id}/close")
def close_pull_request(
    request_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return pull_requests.close(user, workspace_id, request_id)


@router.post("/{request_id}/reopen")
def reopen_pull_request(
    request_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> dict:
    return pull_requests.reopen(user, workspace_id, request_id)
