"""Pydantic schemas for KAN-139 (B2) workspace Slack and Discord webhook channels."""

from __future__ import annotations

import unicodedata
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, SecretStr, model_validator
from pydantic.alias_generators import to_camel

Provider = Literal["slack", "discord"]
ChannelStatus = Literal["active", "broken"]
DeliveryStatus = Literal["sent", "failed"]

DEFAULT_ENABLED_EVENTS: tuple[str, ...] = (
    "workspace.scan_blocked",
    "workspace.scan_review_assigned",
    "workspace.scan_review_overdue",
    "workspace.policy_published",
    "workspace.policy_deactivated",
    "workspace.policy_ending_soon",
    "workspace.github_connection_lost",
    "app.announcement",
)

OFF_BY_DEFAULT_EVENTS: tuple[str, ...] = (
    "workspace.policy_changed",
    "workspace.policy_waiting_approval",
)

ALL_CHANNEL_EVENTS: tuple[str, ...] = DEFAULT_ENABLED_EVENTS + OFF_BY_DEFAULT_EVENTS
_ALLOWED_EVENTS = frozenset(ALL_CHANNEL_EVENTS)


def _clean_label(value: str) -> str:
    if any(unicodedata.category(ch) in ("Cc", "Cf", "Cs", "Zl", "Zp") for ch in value):
        raise ValueError("Remove line breaks and hidden characters.")
    trimmed = value.strip()
    if not trimmed:
        raise ValueError("Enter a channel name.")
    if len(trimmed) > 80:
        raise ValueError("Use 80 characters or fewer.")
    return trimmed


def _validate_events(events: list[str]) -> list[str]:
    deduped: list[str] = []
    seen: set[str] = set()
    for event in events:
        if event not in _ALLOWED_EVENTS:
            raise ValueError("Unknown event type.")
        if event not in seen:
            seen.add(event)
            deduped.append(event)
    return deduped


ChannelLabel = Annotated[str, AfterValidator(_clean_label)]
EventList = Annotated[list[str], AfterValidator(_validate_events), Field(max_length=20)]
WebhookSecret = Annotated[SecretStr, Field(min_length=1, max_length=512)]
TestProofToken = Annotated[str, Field(min_length=1, max_length=512)]
Revision = Annotated[int, Field(strict=True, ge=1, le=2**31 - 1)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel)


class ChannelTestCandidateInput(_Body):
    provider: Provider
    webhook_url: WebhookSecret
    label: ChannelLabel | None = None
    hide_names: bool = False


class ChannelCreateInput(_Body):
    provider: Provider
    label: ChannelLabel
    webhook_url: WebhookSecret
    test_token: TestProofToken
    hide_names: bool = False
    enabled_events: EventList | None = None


class ChannelUpdateInput(_Body):
    label: ChannelLabel | None = None
    hide_names: bool | None = None
    enabled_events: EventList | None = None
    expected_revision: Revision | None = None

    @model_validator(mode="after")
    def _at_least_one_change(self):
        if self.label is None and self.hide_names is None and self.enabled_events is None:
            raise ValueError("Choose at least one setting to update.")
        return self


class ChannelWebhookReplaceInput(_Body):
    webhook_url: WebhookSecret
    test_token: TestProofToken
    expected_revision: Revision | None = None


class EventOptionResponse(BaseModel):
    key: str
    default_enabled: bool = Field(alias="defaultEnabled")
    model_config = ConfigDict(populate_by_name=True)


class NotificationChannelResponse(BaseModel):
    id: str
    workspace_id: str = Field(alias="workspaceId")
    provider: Provider
    label: str
    webhook_hint: str = Field(alias="webhookHint")
    status: ChannelStatus
    paused: bool
    hide_names: bool = Field(alias="hideNames")
    enabled_events: list[str] = Field(alias="enabledEvents")
    secret_readable: bool = Field(alias="secretReadable")
    last_test_at: str | None = Field(alias="lastTestAt")
    last_test_status: DeliveryStatus | None = Field(alias="lastTestStatus")
    last_test_error: str | None = Field(alias="lastTestError")
    last_delivery_at: str | None = Field(alias="lastDeliveryAt")
    last_delivery_status: DeliveryStatus | None = Field(alias="lastDeliveryStatus")
    last_delivery_error: str | None = Field(alias="lastDeliveryError")
    broken_reason: str | None = Field(alias="brokenReason")
    broken_at: str | None = Field(alias="brokenAt")
    revision: int
    created_at: str = Field(alias="createdAt")
    updated_at: str = Field(alias="updatedAt")
    model_config = ConfigDict(populate_by_name=True)


class NotificationChannelListResponse(BaseModel):
    items: list[NotificationChannelResponse]
    limit: int
    can_manage: bool = Field(alias="canManage")
    event_options: list[EventOptionResponse] = Field(alias="eventOptions")
    model_config = ConfigDict(populate_by_name=True)


class ChannelTestResultResponse(BaseModel):
    ok: bool
    status: DeliveryStatus
    tested_at: str = Field(alias="testedAt")
    webhook_hint: str = Field(alias="webhookHint")
    error_code: str | None = Field(default=None, alias="errorCode")
    error_detail: str | None = Field(default=None, alias="errorDetail")
    permanent: bool = False
    test_token: str | None = Field(default=None, alias="testToken")
    channel: NotificationChannelResponse | None = None
    model_config = ConfigDict(populate_by_name=True)
