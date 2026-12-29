from fastapi import APIRouter, Response

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.services import feature_flags

router = APIRouter(tags=["features"])


@router.get("/features")
def get_features(user: CurrentUser) -> dict[str, bool]:
    """Return active feature flags as booleans for any signed-in user."""
    return feature_flags.get_features() | {
        "canCreateWorkspace": feature_flags.can_create_workspace(user.id)
    }


@router.get("/features/public")
def get_public_features(response: Response) -> dict[str, bool]:
    """Return public feature flags safe for pre-sign-in pages."""
    response.headers["Cache-Control"] = "no-store"
    return feature_flags.get_public_features()
