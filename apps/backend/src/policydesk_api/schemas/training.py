from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, StrictBool

RetentionDays = Literal[30, 90, 365]


class TrainingRetentionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    retention_days: RetentionDays | None
    """Days to keep file text; null keeps it forever."""


class TrainingSettings(BaseModel):
    retention_days: RetentionDays | None
    updated_by: UUID | None = None
    updated_at: datetime | None = None


class TrainingExclusionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    excluded: StrictBool


class TrainingSampleExclusion(BaseModel):
    id: UUID
    excluded: bool
    excluded_by: UUID | None
    excluded_at: datetime | None
