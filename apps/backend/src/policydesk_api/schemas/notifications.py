from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class _Input(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")


Category = Literal["app", "workspace", "account"]


class MarkOneInput(_Input):
    read: bool


class MarkManyInput(_Input):
    ids: list[UUID] = Field(min_length=1, max_length=100)
    read: bool


class MarkAllInput(_Input):
    up_to: datetime
    category: Category | None = None
    workspace_id: UUID | None = None
