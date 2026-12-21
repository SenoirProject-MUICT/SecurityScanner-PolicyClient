from typing import Any
from uuid import UUID

from fastapi import APIRouter

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.schemas.policy import ErrorResponse
from policydesk_api.schemas.training import (
    TrainingExclusionInput,
    TrainingRetentionInput,
    TrainingSampleExclusion,
    TrainingSettings,
)
from policydesk_api.services import training_data as service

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
