from uuid import UUID

from fastapi import APIRouter, Query, Request, Response

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.rate_limit import get_sign_in_limiter, reserve
from policydesk_api.schemas.email_invites import Create, Proof, Rotate
from policydesk_api.services import email_invites as invites

router = APIRouter(tags=["Personal invitations"])
BASE = "/workspaces/{workspaceId}/email-invites"


def peer(request: Request) -> str:
    address = request.client.host if request.client else "unknown"
    reserve(get_sign_in_limiter(), "invite:" + address, 120, "Try again later.")
    return address


@router.get(BASE)
def listing(
    workspaceId: UUID,
    user: CurrentUser,
    cursor: UUID | None = None,
    limit: int = Query(25, ge=1, le=100),
):
    return invites.call(
        "list",
        user,
        workspace=str(workspaceId),
        cursor=str(cursor) if cursor else None,
        limit=limit,
    )


@router.post(BASE, status_code=201)
def create(workspaceId: UUID, user: CurrentUser, body: Create, request: Request):
    return invites.issue(
        user, str(workspaceId), body.delivery, peer(request), email=body.email.strip().lower()
    )


@router.post(BASE + "/{inviteId}/rotate")
def rotate(workspaceId: UUID, inviteId: UUID, user: CurrentUser, body: Rotate, request: Request):
    return invites.issue(
        user,
        str(workspaceId),
        body.delivery,
        peer(request),
        invite=str(inviteId),
        generation=body.expectedGeneration,
    )


@router.delete(BASE + "/{inviteId}", status_code=204)
def cancel(workspaceId: UUID, inviteId: UUID, user: CurrentUser):
    invites.call("cancel", user, workspace=str(workspaceId), invite=str(inviteId))
    return Response(status_code=204)


@router.post("/auth/email-invites/inspect")
def inspect(body: Proof, request: Request):
    peer(request)
    return invites.call("inspect", digest=invites.proof_digest(body.token))


@router.post("/auth/email-invites/accept")
def accept(body: Proof, request: Request, user: CurrentUser):
    peer(request)
    return invites.accept(user, body.token)
