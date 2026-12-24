from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field


class HistoryDeletionInput(BaseModel):
    # The repository's name as typed to confirm. The database compares it exactly.
    name: str = Field(max_length=255)


class HistoryDeletion(BaseModel):
    """What an old link to a deleted history can say."""

    repository_id: UUID
    repository_name: str
    deleted_by_name: str | None
    deleted_at: datetime


class HistoryDeletionResult(HistoryDeletion):
    already_deleted: bool
