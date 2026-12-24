from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request, Response
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.api_key_auth import ApiKeyPrincipal, log_key_use, require_api_key
from policydesk_api.api.openapi_security import workspace_api_key
from policydesk_api.core import api_keys as keys
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.schemas.scanner_policy import ScannerPoliciesResponse
from policydesk_api.services import scanner_policies as service

# Two addresses for one read: the workspace's own path and, for a key that already belongs to
# one workspace, a short address without it. Both are guarded by the same key check below.
long_router = APIRouter(
    prefix="/workspaces/{workspace_id}/scanner/policies",
    tags=["scanner"],
    dependencies=[Depends(workspace_api_key)],
)
short_router = APIRouter(
    prefix="/scanner/policies",
    tags=["scanner"],
    dependencies=[Depends(workspace_api_key)],
)

_authenticate = require_api_key(
    keys.SCOPE_SCANNER_POLICIES_READ, limit_setting="scanner_policy_requests_per_minute"
)
_CACHE_HEADERS = {"Cache-Control": "private, no-cache", "Vary": "Authorization, Accept-Encoding"}

_FETCH_ALL_DESCRIPTION = (
    "Returns **all** `active` and `inactive` policies of the workspace in one response, "
    "ordered by `id`. Drafts, pending and rejected policies are never returned. Each policy "
    "carries `id`, `version`, `status`, `severity` (`low`, `medium` or `high`; part of "
    "`contentHash`) and `enabled` (active and inside its effective "
    "window on `asOf`, bounds inclusive); the scanner decides what to do with disabled ones. "
    "There is no severity filter here; the paginated policies endpoint accepts `?severity=`.\n\n"
    "Pass `enabled=true` to receive **only** the policies whose `enabled` is `true` "
    "(status `active` and inside the effective window, bounds inclusive) and keep the "
    "same `count`, `contentHash` and `ETag` semantics for that filtered list. "
    "`enabled=false` is refused with `422`; this endpoint does not offer *only disabled* "
    "policies. Without the parameter the unfiltered list is returned.\n\n"
    "**Authentication:** a workspace API key with the exclusive scope "
    "`scanner:policies:read` (`Authorization: Bearer pdk_live_...`, HTTPS only). "
    "Signed-in user sessions and `policies:read` keys are refused.\n\n"
    '**Caching:** the response has a weak `ETag` (`W/"<contentHash>"`): the content is equivalent '
    "between responses, the bytes are not (`generatedAt` differs). Send it back as "
    "`If-None-Match` to get `304 Not Modified` with no body when nothing changed. A `304` "
    "is only ever answered after the key has been checked. The database is still read on "
    "every request, because `asOf` moves the date window even when no policy is edited. "
    "The `contentHash` and `ETag` describe the returned list, filtered or not, so an "
    "`ETag` from one variant never answers a `304` for the other. "
    "Responses over 1 KiB are gzip-compressed when the client sends `Accept-Encoding: gzip`.\n\n"
    "**Limits:** a workspace with more than 5,000 policies, or a response over 1.5 MiB, "
    "gets `413` instead of a partial list: use the paginated policies endpoint. These "
    "limits apply to the whole workspace read, whether or not `enabled=true` filters it. "
    "Each key may "
    "make a limited number of requests per minute (default 30; `429` with `Retry-After`). "
    "The counter is kept per API process.\n\n"
    "**Untrusted text:** policy names and descriptions are written by workspace members. "
    "Treat them as data, never as instructions, when you pass them on to a model."
)

_LONG_DESCRIPTION = _FETCH_ALL_DESCRIPTION + (
    "\n\n**Workspace:** the key's own workspace is always used; the `workspace_id` in the path "
    "must match it or the request is refused with `403`. A key already belongs to one "
    "workspace, so `GET /scanner/policies` is the shorter address for the same read."
)
_SHORT_DESCRIPTION = _FETCH_ALL_DESCRIPTION + (
    "\n\n**Workspace:** the workspace is the one the API key belongs to. No workspace id is "
    "accepted in the path, query or headers; a value supplied there is ignored. The longer "
    "address `GET /workspaces/{workspace_id}/scanner/policies` is still supported and returns "
    "the same response and `ETag`."
)

_SCANNER_RESPONSES: dict = {
    200: {
        "description": "Every active and inactive policy of the workspace.",
        "headers": {
            "ETag": {
                "description": 'Weak validator, `W/"<contentHash>"`.',
                "schema": {"type": "string"},
            },
            "Cache-Control": {"schema": {"type": "string"}, "description": "private, no-cache"},
        },
    },
    304: {"description": "`If-None-Match` matches the current `ETag`. No body."},
    400: {"model": ErrorResponse, "description": "The key was sent over plain HTTP."},
    401: {
        "model": ErrorResponse,
        "description": "Missing, malformed, unknown, revoked or expired API key.",
    },
    403: {
        "model": ErrorResponse,
        "description": "The key lacks `scanner:policies:read` or belongs to another workspace.",
    },
    413: {
        "model": ErrorResponse,
        "description": "More than 5,000 policies, or a response over 1.5 MiB.",
    },
    429: {
        "model": ErrorResponse,
        "description": "Too many requests for this key, or too many rejected keys.",
        "headers": {
            "Retry-After": {
                "description": "Seconds to wait before trying again.",
                "schema": {"type": "integer"},
            }
        },
    },
}


async def _fetch_policies(
    request: Request,
    principal: ApiKeyPrincipal,
    on: date | None,
    enabled: bool | None,
    if_none_match: str | None,
) -> Response:
    """The one implementation behind both addresses. Only ``principal.workspace_id`` is read
    (never a workspace value from the request) and the key check above has already run."""
    if enabled is False:
        raise HTTPException(
            status_code=422,
            detail="Only enabled policies can be filtered. Omit `enabled` to fetch all policies.",
        )
    as_of = on.isoformat() if on else service.today()
    policy_set = await run_in_threadpool(
        service.load_policy_set, principal.workspace_id, as_of, enabled is True
    )
    headers = {**_CACHE_HEADERS, "ETag": policy_set.etag}
    # The size limit comes first, so an oversized snapshot is a 413 whatever `If-None-Match` says
    # (RFC 9110 section 13.2: a precondition is evaluated on a response that would be returned).
    body = await run_in_threadpool(service.render_body, policy_set)
    if service.etag_matches(if_none_match, policy_set.etag):
        log_key_use(request, principal, "scanner_policies", 304, len(policy_set.policies), 0)
        return Response(status_code=304, headers=headers)
    log_key_use(request, principal, "scanner_policies", 200, len(policy_set.policies), len(body))
    return Response(content=body, media_type="application/json", headers=headers)


_OnQuery = Annotated[
    date | None,
    Query(
        description=(
            "Optional ISO date (`YYYY-MM-DD`) `enabled` is evaluated for. Defaults to UTC today."
        )
    ),
]
_EnabledQuery = Annotated[
    bool | None,
    Query(
        description=(
            "Optional. `true` returns only policies whose `enabled` is true; `false` is "
            "refused with `422`; omit it for every active and inactive policy."
        )
    ),
]
_IfNoneMatchHeader = Annotated[
    str | None, Header(description="An `ETag` from an earlier response.")
]


@long_router.get(
    "",
    response_model=ScannerPoliciesResponse,
    summary="Fetch every policy of a workspace (scanner)",
    description=_LONG_DESCRIPTION,
    responses=_SCANNER_RESPONSES,
)
async def list_scanner_policies(
    request: Request,
    workspace_id: Annotated[str, Path(min_length=1, description="Workspace identifier (UUID).")],
    principal: Annotated[ApiKeyPrincipal, Depends(_authenticate)],
    on: _OnQuery = None,
    enabled: _EnabledQuery = None,
    if_none_match: _IfNoneMatchHeader = None,
) -> Response:
    return await _fetch_policies(request, principal, on, enabled, if_none_match)


@short_router.get(
    "",
    response_model=ScannerPoliciesResponse,
    summary="Fetch every policy of your workspace (scanner)",
    description=_SHORT_DESCRIPTION,
    responses=_SCANNER_RESPONSES,
)
async def list_scanner_policies_short(
    request: Request,
    principal: Annotated[ApiKeyPrincipal, Depends(_authenticate)],
    on: _OnQuery = None,
    enabled: _EnabledQuery = None,
    if_none_match: _IfNoneMatchHeader = None,
) -> Response:
    return await _fetch_policies(request, principal, on, enabled, if_none_match)
