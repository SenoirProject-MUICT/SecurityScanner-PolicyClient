"""Platform-wide endpoints. Administration endpoints added here depend on PlatformOwner (403 for
everyone else); /platform/me is the one any signed-in user may read, so the client knows its role."""

from fastapi import APIRouter

from policydesk_api.api.dependencies import CurrentUser, PlatformOwner
from policydesk_api.repositories import platform_setup as repository
from policydesk_api.schemas.repository import StartPlatformGithubAppInput
from policydesk_api.services import github_app_setup

router = APIRouter(prefix="/platform", tags=["platform"])


@router.get("/me")
def get_platform_me(user: CurrentUser) -> dict:
    owner = repository.read().owner_id
    return {
        "isPlatformOwner": owner is not None and owner == user.id,
        "setupCompleted": owner is not None,
    }


@router.post("/github/app/manifest")
def start_github_app_setup(payload: StartPlatformGithubAppInput, user: PlatformOwner) -> dict:
    """Creates the server-wide GitHub App during first-run setup. Platform owner only (workspace roles
    count for nothing); 409 {reason} when an App already exists."""
    return github_app_setup.start_for_platform(
        user, payload.target, payload.organization, payload.public
    )
