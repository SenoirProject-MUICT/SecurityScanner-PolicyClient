"""Platform-wide endpoints. Administration endpoints added here depend on PlatformOwner (403 for
everyone else); /platform/me is the one any signed-in user may read, so the client knows its role."""

from fastapi import APIRouter

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.repositories import platform_setup as repository

router = APIRouter(prefix="/platform", tags=["platform"])


@router.get("/me")
def get_platform_me(user: CurrentUser) -> dict:
    owner = repository.read().owner_id
    return {
        "isPlatformOwner": owner is not None and owner == user.id,
        "setupCompleted": owner is not None,
    }
