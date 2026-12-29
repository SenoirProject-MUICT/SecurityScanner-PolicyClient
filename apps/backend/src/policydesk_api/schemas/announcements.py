"""Request and response schemas for KAN-122 (B3) announcements."""

import re
import unicodedata
from datetime import datetime, timedelta
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

HEADLINE_MAX = 90
DETAILS_MAX = 1000
LINK_MAX = 2048
CHANNELS_MAX = 10
IMPORTANT_MAX_DURATION = timedelta(days=14)

_HEADLINE_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_DETAILS_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_WHITESPACE_RE = re.compile(r"\s")
_HIDDEN_FORMAT_RE = re.compile(r"[\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]")
_HIDDEN_FORMAT_NO_ZWJ_RE = re.compile(
    r"[\u061c\u200b\u200c\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]"
)
_EMOJI_ZWJ_RE = re.compile(
    r"([\u2600-\u27bf\u2b50-\u2b55\U0001f000-\U0001faff]\ufe0f?)\u200d"
    r"(?=[\u2600-\u27bf\u2b50-\u2b55\U0001f000-\U0001faff])"
)
_ODD_COMMA_RE = re.compile(r"[\uff0c\ufe50\uff64\u060c\u3001\u201a]")
_RESERVED_WORKSPACE_AUTHOR_TERMS = ("platformowner", "administrator", "zentra")


def has_disallowed_hidden_chars(value: str) -> bool:
    """Reject bidi and zero-width formatting characters, allowing U+200D only between two emoji."""
    if _HIDDEN_FORMAT_NO_ZWJ_RE.search(value):
        return True
    return "\u200d" in _EMOJI_ZWJ_RE.sub("", value)


def has_mixed_latin_confusable_script(value: str) -> bool:
    """Detect Latin mixed with Cyrillic or Greek letters (homoglyph spoofing)."""
    normalized = unicodedata.normalize("NFKC", value)
    has_latin = False
    has_cyrillic = False
    has_greek = False
    for ch in normalized:
        if not ch.isalpha():
            continue
        name = unicodedata.name(ch, "")
        if "LATIN" in name:
            has_latin = True
        elif "CYRILLIC" in name:
            has_cyrillic = True
        elif "GREEK" in name:
            has_greek = True
        if has_latin and (has_cyrillic or has_greek):
            return True
    return False


def _has_disallowed_author_controls(value: str) -> bool:
    return (
        has_disallowed_hidden_chars(value)
        or bool(_HEADLINE_CONTROL_RE.search(value))
        or any(unicodedata.category(ch) in ("Cc", "Cs", "Zl", "Zp") for ch in value)
    )


def sanitize_workspace_author_name(raw: str | None) -> str:
    """Keep workspace announcement author names plain and distinct from server-wide wording."""
    if (
        not raw
        or _has_disallowed_author_controls(raw)
        or has_mixed_latin_confusable_script(raw)
        or _ODD_COMMA_RE.search(raw)
    ):
        return "Workspace owner"
    trimmed = raw.strip()
    if not trimmed or trimmed.startswith(",") or ",," in trimmed or trimmed.count(",") > 1:
        return "Workspace owner"
    head = trimmed.split(",", 1)[0]
    cleaned = " ".join(head.split())
    if not cleaned:
        return "Workspace owner"
    decomposed = unicodedata.normalize("NFKD", cleaned).casefold()
    folded = "".join(
        ch
        for ch in decomposed
        if not unicodedata.category(ch).startswith(("M", "P", "S", "Z", "C"))
    )
    if any(term in folded for term in _RESERVED_WORKSPACE_AUTHOR_TERMS):
        return "Workspace owner"
    return cleaned[:120]


def sanitize_platform_author_name(raw: str | None) -> str:
    """Keep platform announcement author names plain, single-script safe, and comma-free."""
    if (
        not raw
        or _has_disallowed_author_controls(raw)
        or has_mixed_latin_confusable_script(raw)
        or "," in raw
        or _ODD_COMMA_RE.search(raw)
    ):
        return "Platform owner"
    cleaned = " ".join(raw.split())
    if not cleaned:
        return "Platform owner"
    return cleaned[:120]


def validate_channel_ids(value: list[UUID] | None) -> list[UUID] | None:
    if value is None:
        return None
    deduped = list(dict.fromkeys(value))
    if len(deduped) > CHANNELS_MAX:
        raise ValueError(f"Choose at most {CHANNELS_MAX} channels.")
    return deduped


AnnouncementLevel = Literal["normal", "important"]
AnnouncementScope = Literal["workspace", "platform"]
AnnouncementState = Literal["scheduled", "active", "ended"]
AcknowledgementAction = Literal["dismissed", "confirmed"]


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class _Schema(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")


def _reject_surrogates(value: str) -> None:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError("Input contains an invalid character.") from error


def validate_headline(value: str) -> str:
    _reject_surrogates(value)
    if _HEADLINE_CONTROL_RE.search(value) or has_disallowed_hidden_chars(value):
        raise ValueError("Headline must be a single line of plain text.")
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Headline cannot be empty.")
    if len(cleaned) > HEADLINE_MAX:
        raise ValueError(f"Headline must be {HEADLINE_MAX} characters or fewer.")
    return cleaned


def validate_details(value: str) -> str:
    _reject_surrogates(value)
    normalized = value.replace("\r\n", "\n").replace("\r", "\n")
    if _DETAILS_CONTROL_RE.search(normalized) or has_disallowed_hidden_chars(normalized):
        raise ValueError("Details contain unsupported control characters.")
    cleaned = normalized.strip()
    if len(cleaned) > DETAILS_MAX:
        raise ValueError(f"Details must be {DETAILS_MAX} characters or fewer.")
    return cleaned


def validate_https_link(value: str | None) -> str | None:
    if value is None:
        return None
    _reject_surrogates(value)
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > LINK_MAX:
        raise ValueError(f"Link must be {LINK_MAX} characters or fewer.")
    if (
        _HEADLINE_CONTROL_RE.search(cleaned)
        or _WHITESPACE_RE.search(cleaned)
        or _HIDDEN_FORMAT_RE.search(cleaned)
        or "\\" in cleaned
    ):
        raise ValueError("Link must be a valid https:// address without spaces.")
    if not cleaned.startswith("https://"):
        raise ValueError("Link must start with https://.")
    parts = urlsplit(cleaned)
    if parts.scheme != "https":
        raise ValueError("Link must start with https://.")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise ValueError("Link cannot contain a username or password.")
    if not parts.hostname:
        raise ValueError("Link must include a valid host name.")
    try:
        _ = parts.port
    except ValueError as error:
        raise ValueError("Link must include a valid port number.") from error
    return cleaned


def _require_aware(value: datetime | None, field_name: str) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError(f"{field_name} must include a time zone.")
    return value


def validate_window(level: AnnouncementLevel, starts_at: datetime, ends_at: datetime) -> None:
    if ends_at <= starts_at:
        raise ValueError("End time must be after the start time.")
    if level == "important" and ends_at > starts_at + IMPORTANT_MAX_DURATION:
        raise ValueError("Important announcements can last at most 14 days.")


class AnnouncementCreateInput(_Schema):
    level: AnnouncementLevel
    headline: str
    details: str = ""
    link_url: str | None = None
    starts_at: datetime | None = None
    ends_at: datetime
    channel_ids: list[UUID] | None = None

    @field_validator("channel_ids")
    @classmethod
    def _check_channel_ids(cls, value: list[UUID] | None) -> list[UUID] | None:
        return validate_channel_ids(value)

    @field_validator("headline")
    @classmethod
    def _check_headline(cls, value: str) -> str:
        return validate_headline(value)

    @field_validator("details")
    @classmethod
    def _check_details(cls, value: str) -> str:
        return validate_details(value)

    @field_validator("link_url")
    @classmethod
    def _check_link(cls, value: str | None) -> str | None:
        return validate_https_link(value)

    @field_validator("starts_at")
    @classmethod
    def _check_starts_at(cls, value: datetime | None) -> datetime | None:
        return _require_aware(value, "Start time")

    @field_validator("ends_at")
    @classmethod
    def _check_ends_at(cls, value: datetime) -> datetime:
        checked = _require_aware(value, "End time")
        assert checked is not None
        return checked

    @model_validator(mode="after")
    def _check_window(self) -> "AnnouncementCreateInput":
        if self.starts_at is not None:
            validate_window(self.level, self.starts_at, self.ends_at)
        return self


class AnnouncementUpdateInput(_Schema):
    level: AnnouncementLevel | None = None
    headline: str | None = None
    details: str | None = None
    link_url: str | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    require_reconfirm: StrictBool = False
    channel_ids: list[UUID] | None = None

    @field_validator("channel_ids")
    @classmethod
    def _check_channel_ids(cls, value: list[UUID] | None) -> list[UUID] | None:
        return validate_channel_ids(value)

    @field_validator("headline")
    @classmethod
    def _check_headline(cls, value: str | None) -> str | None:
        return None if value is None else validate_headline(value)

    @field_validator("details")
    @classmethod
    def _check_details(cls, value: str | None) -> str | None:
        return None if value is None else validate_details(value)

    @field_validator("link_url")
    @classmethod
    def _check_link(cls, value: str | None) -> str | None:
        return validate_https_link(value)

    @field_validator("starts_at")
    @classmethod
    def _check_starts_at(cls, value: datetime | None) -> datetime | None:
        return _require_aware(value, "Start time")

    @field_validator("ends_at")
    @classmethod
    def _check_ends_at(cls, value: datetime | None) -> datetime | None:
        return _require_aware(value, "End time")


class AnnouncementAcknowledgeInput(_Schema):
    version: int = Field(strict=True, ge=1, le=2**31 - 1)


class AnnouncementResponse(_Schema):
    id: str
    scope: AnnouncementScope
    workspace_id: str | None
    level: AnnouncementLevel
    headline: str
    details: str
    link_url: str | None
    starts_at: str
    ends_at: str
    ended_at: str | None
    state: AnnouncementState
    version: int
    created_by_name: str
    created_at: str
    updated_at: str
    acknowledged_version: int | None
    acknowledged_at: str | None
    acknowledged_action: AcknowledgementAction | None
    needs_acknowledgement: bool
    channel_ids: list[str] = Field(default_factory=list)


class AnnouncementListResponse(_Schema):
    items: list[AnnouncementResponse]
    can_manage: bool


class AnnouncementCurrentListResponse(_Schema):
    items: list[AnnouncementResponse]


class AnnouncementAcknowledgeResponse(_Schema):
    announcement_id: str
    version: int
    action: AcknowledgementAction
    acknowledged_at: str
    already_acknowledged: bool


class ConfirmedMemberEntry(_Schema):
    user_id: str
    display_name: str
    role: str
    acknowledged_at: str
    action: AcknowledgementAction


class UnconfirmedMemberEntry(_Schema):
    user_id: str
    display_name: str
    role: str


class WorkspaceAnnouncementConfirmationsResponse(_Schema):
    announcement_id: str
    workspace_id: str
    version: int
    level: AnnouncementLevel
    confirmed_count: int
    total_members: int
    confirmed: list[ConfirmedMemberEntry]
    unconfirmed: list[UnconfirmedMemberEntry]


class PlatformAnnouncementConfirmationsResponse(_Schema):
    """Platform owner sees ONLY aggregate counts — never names, emails, user IDs, or times."""

    announcement_id: str
    version: int
    level: AnnouncementLevel
    confirmed_count: int
    total_users: int
