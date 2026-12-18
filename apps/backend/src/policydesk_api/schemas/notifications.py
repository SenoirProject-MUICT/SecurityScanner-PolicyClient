from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool

from policydesk_api.services.notification_catalogue import CATALOGUE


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


class NotificationPreferencesInput(_Input):
    app: StrictBool
    workspace: StrictBool


class NotificationPreferences(NotificationPreferencesInput):
    account: Literal[True] = True
    locked_categories: tuple[Literal["account"]] = ("account",)


NotificationRole = Literal["owner", "security_admin", "reviewer"]


class NotificationRuleInput(_Input):
    type: str = Field(max_length=100)
    enabled: StrictBool
    roles: list[NotificationRole] = Field(max_length=3)


class NotificationRulesInput(_Input):
    rules: list[NotificationRuleInput] = Field(max_length=len(CATALOGUE))


class NotificationRule(NotificationRuleInput):
    allowed_roles: tuple[str, ...]
    default_roles: tuple[str, ...]


class NotificationRules(_Input):
    can_manage: bool
    rules: list[NotificationRule]
