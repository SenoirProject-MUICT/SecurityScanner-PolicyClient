from fastapi import APIRouter

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.services import feature_flags

router = APIRouter(tags=["features"])


@router.get("/features")
def get_features(user: CurrentUser) -> dict[str, bool]:
    """Return active feature flags as booleans for any signed-in user."""
    return feature_flags.get_features() | {
        "canCreateWorkspace": feature_flags.can_create_workspace(user.id)
    }
