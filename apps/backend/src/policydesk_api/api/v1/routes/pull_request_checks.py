from typing import Any

from fastapi import APIRouter, Path, Query
from fastapi.responses import PlainTextResponse

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.pull_request_checks import PullRequestChecks
from policydesk_api.services import pull_request_checks

router = APIRouter(prefix="/review-requests", tags=["pull request checks"])

READ_ERRORS: dict[int | str, dict[str, Any]] = {
    401: {"description": "Authentication required"},
    403: {"description": "Active workspace membership required"},
    404: {"description": "Pull request or GitHub resource not found"},
    409: {"description": "GitHub installation suspended"},
    429: {
        "description": "GitHub rate limit reached",
        "headers": {
            "Retry-After": {"schema": {"type": "integer"}, "description": "Seconds to wait"}
        },
    },
    502: {"description": "GitHub Actions is unavailable"},
}


@router.get("/{request_id}/checks", responses=READ_ERRORS)
def get_checks(
    request_id: str, user: CurrentUser, workspace_id: str = Query(min_length=1)
) -> PullRequestChecks:
    """List Actions runs, jobs and steps for the current pull request head."""
    return pull_request_checks.get_checks(user, workspace_id, request_id)


@router.get(
    "/{request_id}/checks/jobs/{job_id}/log",
    response_class=PlainTextResponse,
    responses={
        **READ_ERRORS,
        200: {
            "description": "Job log text. Large logs contain the first and last 2 MiB.",
            "headers": {
                "Link": {
                    "description": "GitHub job page URL with rel=alternate",
                    "schema": {"type": "string"},
                },
                "X-Log-Truncated": {
                    "description": "Whether a middle section was removed",
                    "schema": {"type": "boolean"},
                },
                "Cache-Control": {"schema": {"type": "string", "example": "no-store"}},
            },
        },
        409: {"description": "Job still running or GitHub installation suspended"},
    },
)
def get_job_log(
    request_id: str,
    user: CurrentUser,
    job_id: int = Path(gt=0),
    workspace_id: str = Query(min_length=1),
) -> PlainTextResponse:
    """Download a finished job log on demand for an active workspace member."""
    content, truncated, url = pull_request_checks.get_job_log(
        user, workspace_id, request_id, job_id
    )
    return PlainTextResponse(
        content,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Link": f'<{url}>; rel="alternate"',
            "X-Log-Truncated": str(truncated).lower(),
        },
    )
