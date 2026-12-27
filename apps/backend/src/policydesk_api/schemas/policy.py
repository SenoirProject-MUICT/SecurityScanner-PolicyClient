from datetime import UTC, date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from policydesk_api.core.validation import parse_iso_date, reject_nul_bytes

MIN_POLICY_NAME_LENGTH = 3
MAX_POLICY_NAME_LENGTH = 160
MAX_POLICY_LABELS = 50
MAX_POLICY_LABEL_LENGTH = 32
MIN_EFFECTIVE_YEAR = 1900
MAX_EFFECTIVE_YEAR = 2100
MAX_LOCAL_DATE_OFFSET_DAYS = 1


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


def _utc_today() -> date:
    return datetime.now(UTC).date()


def _validate_local_date(value: str | None) -> str | None:
    """The acting user's calendar date, so "scheduled" matches the badge the client shows.

    A malformed value is refused. A well-formed but implausible one — real time zones span
    UTC-12 to UTC+14, so at most one day either side of the server's UTC date — only
    affects a history label, so it is treated as absent and the caller falls back to the
    server's UTC date rather than failing the whole change.
    """
    if value is None:
        return None
    parsed = parse_iso_date(value)
    if parsed is None:
        return None
    offset = (date.fromisoformat(parsed) - _utc_today()).days
    if abs(offset) > MAX_LOCAL_DATE_OFFSET_DAYS:
        return None
    return parsed


def _validate_effective_date(value: str | None) -> str | None:
    parsed = parse_iso_date(value)
    if parsed is None:
        return None
    if not (MIN_EFFECTIVE_YEAR <= date.fromisoformat(parsed).year <= MAX_EFFECTIVE_YEAR):
        raise ValueError(
            f"Dates must be between {MIN_EFFECTIVE_YEAR}-01-01 and {MAX_EFFECTIVE_YEAR}-12-31."
        )
    return parsed


_NAME_DESCRIPTION = "Human-readable policy name."
_DESCRIPTION_HELP = "Policy summary and rule details."
_LABELS_DESCRIPTION = "Workspace label names attached to the policy."
_SEVERITY_DESCRIPTION = (
    "How serious it is if this policy is broken. Lowercase: `low`, `medium` or `high`. "
    "New and existing policies default to `medium`, never null."
)

PolicySeverity = Literal["low", "medium", "high"]


class PolicyEditableFields(BaseModel):
    """Shared base for user-editable policy fields.

    Both ``PolicyInput`` and ``PolicyResponse`` inherit from this model, and
    ``services.policies.MATERIAL_FIELDS`` is derived from its field names.
    Any field added here is therefore treated as material (editing it on an
    approved policy reopens review when policy review is enabled).
    """

    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    name: Annotated[str, Field(description=_NAME_DESCRIPTION)]
    description: Annotated[str, Field(description=_DESCRIPTION_HELP)] = ""
    labels: Annotated[list[str], Field(description=_LABELS_DESCRIPTION)] = Field(
        default_factory=list
    )
    effective_from: str | None = Field(
        default=None, description="Optional ISO date (YYYY-MM-DD) when the policy starts applying."
    )
    effective_until: str | None = Field(
        default=None, description="Optional ISO date (YYYY-MM-DD) when the policy stops applying."
    )
    severity: PolicySeverity = Field(
        default="medium",
        description=_SEVERITY_DESCRIPTION,
    )


class PolicyInput(PolicyEditableFields):
    name: Annotated[
        str,
        Field(min_length=1, max_length=MAX_POLICY_NAME_LENGTH, description=_NAME_DESCRIPTION),
    ]
    description: Annotated[
        str,
        Field(max_length=10000, description=_DESCRIPTION_HELP),
    ] = ""
    labels: Annotated[
        list[str],
        Field(max_length=MAX_POLICY_LABELS, description=_LABELS_DESCRIPTION),
    ] = Field(default_factory=list)
    # Authors keep a draft or save the policy. Anything but "draft" means "save it";
    # the workspace's review setting decides whether that submits or publishes.
    status: Literal["draft", "pending", "active"] = Field(
        default="draft",
        description="Requested workflow state on save. The workspace review setting decides the resulting status.",
    )
    # The acting user's calendar date, used to record "scheduled" activity consistently
    # with the status badge the client renders. Optional: the server falls back to UTC.
    local_date: str | None = Field(
        default=None,
        description="Optional caller local ISO date (YYYY-MM-DD) used for activity logging.",
    )

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        reject_nul_bytes(value)
        cleaned = value.strip()
        if len(cleaned) < MIN_POLICY_NAME_LENGTH:
            raise ValueError(
                f"Policy name must be at least {MIN_POLICY_NAME_LENGTH} non-whitespace characters."
            )
        if len(cleaned) > MAX_POLICY_NAME_LENGTH:
            raise ValueError(f"Policy name cannot exceed {MAX_POLICY_NAME_LENGTH} characters.")
        return cleaned

    @field_validator("description")
    @classmethod
    def _validate_description(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value

    @field_validator("labels")
    @classmethod
    def _validate_labels(cls, values: list[str]) -> list[str]:
        if len(values) > MAX_POLICY_LABELS:
            raise ValueError(f"A policy can have at most {MAX_POLICY_LABELS} labels.")
        cleaned_labels: list[str] = []
        seen: set[str] = set()
        for raw in values:
            reject_nul_bytes(raw)
            cleaned = raw.strip()
            if not cleaned:
                raise ValueError("Labels cannot be empty.")
            if len(cleaned) > MAX_POLICY_LABEL_LENGTH:
                raise ValueError(f"Each label can be at most {MAX_POLICY_LABEL_LENGTH} characters.")
            key = cleaned.lower()
            if key in seen:
                raise ValueError("Duplicate labels are not allowed.")
            seen.add(key)
            cleaned_labels.append(cleaned)
        return cleaned_labels

    @field_validator("effective_from", "effective_until")
    @classmethod
    def _valid_date(cls, value: str | None) -> str | None:
        return _validate_effective_date(value)

    @field_validator("local_date")
    @classmethod
    def _valid_local_date(cls, value: str | None) -> str | None:
        return _validate_local_date(value)

    @model_validator(mode="after")
    def _valid_date_range(self) -> "PolicyInput":
        if (
            self.effective_from
            and self.effective_until
            and self.effective_until < self.effective_from
        ):
            raise ValueError("The end date must be on or after the start date.")
        return self


class PolicyCreateInput(PolicyInput):
    # Not stored: it only says how to read `labels`.
    picked_labels: list[Annotated[str, Field(max_length=200)]] | None = Field(
        default=None,
        max_length=200,
        description=(
            "The names in `labels` that the person picked from the workspace's existing labels. "
            "If one no longer exists, nothing is saved and the answer is 409 with reason "
            "`label_changed`. Every other name that does not exist yet is created."
        ),
    )


class PolicyUpdateInput(PolicyInput):
    expected_version: int = Field(ge=1)
    # Not an editable field: it only says how to read `labels`, so it is never stored. The
    # size caps are generous so a policy saved under older label rules can still be sent back.
    base_labels: list[Annotated[str, Field(max_length=200)]] | None = Field(
        default=None,
        max_length=200,
        description=(
            "The labels the editor loaded. When sent, only the labels added to or removed from "
            "this list are applied to the policy's current labels. Omit to replace the labels. "
            "Required to change the labels of an approved policy: without it that save is "
            "refused with 409."
        ),
    )

    @field_validator("base_labels")
    @classmethod
    def _validate_base_labels(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        for raw in values:
            reject_nul_bytes(raw)
        return [raw.strip() for raw in values]

    # Omitted severity means "unchanged". Defaults are not validated, so `None` only ever means
    # omitted: a sent `null` is refused, and the published schema offers neither null nor a default.
    severity: PolicySeverity = Field(  # ty: ignore[no-matching-overload]
        default=None,
        description=_SEVERITY_DESCRIPTION,
        json_schema_extra=lambda schema: schema.pop("default", None),
    )


PolicyStatus = Literal["draft", "pending", "active", "inactive", "rejected"]


class PolicyResponse(PolicyEditableFields):
    """Canonical API representation of a policy record (single source of truth for OpenAPI)."""

    id: str = Field(description="Unique policy identifier (UUID).")
    workspace_id: str = Field(description="Workspace that owns this policy (UUID).")
    status: PolicyStatus = Field(
        description="Workflow status of the policy. Only 'active' policies are enabled."
    )
    owner_id: str = Field(
        default="",
        description="User ID of the policy creator (UUID), or empty string if unavailable.",
    )
    created_by: str = Field(
        default="",
        description="Display name of the member who created the policy.",
    )
    created_by_avatar_url: str | None = Field(
        default=None,
        description="Public avatar URL of the creator when uploaded.",
    )
    created_at: str = Field(description="ISO 8601 timestamp when the policy was created.")
    updated_at: str = Field(description="ISO 8601 timestamp when the policy was last updated.")
    version: int = Field(
        default=1,
        ge=1,
        description="Content version incremented on every material edit.",
    )
    submitted_by: str | None = Field(
        default=None,
        description="User ID of the member who last submitted the policy for review.",
    )
    submitted_at: str | None = Field(
        default=None,
        description="ISO 8601 timestamp of the last review submission.",
    )

    @model_validator(mode="before")
    @classmethod
    def _coerce_nullable_defaults(cls, data: object) -> object:
        if not isinstance(data, dict):
            return data
        normalized = dict(data)
        if normalized.get("description") is None:
            normalized["description"] = ""
        if normalized.get("labels") is None:
            normalized["labels"] = []
        if normalized.get("owner_id") is None:
            normalized["owner_id"] = ""
        if normalized.get("created_by") is None:
            normalized["created_by"] = ""
        if not normalized.get("version"):
            normalized["version"] = 1
        if normalized.get("severity") not in ("low", "medium", "high"):
            normalized["severity"] = "medium"
        return normalized


class PolicyPageResponse(BaseModel):
    """Paginated policy collection returned by the external policies endpoint."""

    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    items: list[PolicyResponse] = Field(description="Policies matching the requested filters.")
    limit: int = Field(ge=1, description="Maximum number of policies requested for this page.")
    offset: int = Field(ge=0, description="Zero-based index of the first returned policy.")
    total: int = Field(ge=0, description="Total number of matching policies in the workspace.")


class ErrorResponse(BaseModel):
    """Standard error payload returned by the API."""

    detail: str = Field(description="Human-readable explanation of the error.")


class PolicyStatusInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    status: Literal["active", "inactive"]
    local_date: str | None = None

    @field_validator("local_date")
    @classmethod
    def _valid_local_date(cls, value: str | None) -> str | None:
        return _validate_local_date(value)


class PolicyPublishInput(BaseModel):
    """The body of a publish action: the acting user's calendar date."""

    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    local_date: str | None = None

    @field_validator("local_date")
    @classmethod
    def _valid_local_date(cls, value: str | None) -> str | None:
        return _validate_local_date(value)


class PolicyExportInput(PolicyPublishInput):
    """Which policies go into an export, and the caller's calendar date (for "Starts" and
    "Ended"). An unknown field is refused: a misspelt `policyIds` must not export everything."""

    model_config = ConfigDict(extra="forbid")

    policy_ids: list[UUID] | None = Field(
        default=None,
        min_length=1,
        description="The policies to export: the ones on screen or picked. Leave out for all.",
    )


class ApprovalDecisionInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    note: str = Field(default="", max_length=1000)
    expected_version: int | None = Field(default=None, ge=1)

    @field_validator("note")
    @classmethod
    def _no_nul_note(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value


class ReviewDecisionInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    note: str = Field(default="", max_length=1000)
    expected_version: int = Field(ge=1)
    # Only approval can record "scheduled" activity, but the input is shared with rejection.
    local_date: str | None = None

    @field_validator("note")
    @classmethod
    def _no_nul_note(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value

    @field_validator("local_date")
    @classmethod
    def _valid_local_date(cls, value: str | None) -> str | None:
        return _validate_local_date(value)


class PolicyVersionResponse(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    id: str
    workspace_id: str
    policy_id: str
    version: int = Field(ge=1, le=2_147_483_647)
    name: str
    description: str = ""
    labels: list[str] = Field(default_factory=list)
    effective_from: str | None = None
    effective_until: str | None = None
    severity: PolicySeverity = Field(
        default="medium",
        description=_SEVERITY_DESCRIPTION,
    )
    status: Literal["draft", "pending", "active", "inactive", "rejected"]
    created_by: str | None = None
    created_by_name: str = ""
    created_at: str | None = None


class PolicyBulkItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    updated_at: AwareDatetime | None = Field(
        default=None,
        alias="updatedAt",
        description=(
            "Exact updatedAt from the list. Required for delete and optional for activate "
            "and deactivate. A mismatch returns changed_since_read without changing the policy."
        ),
    )

    @field_validator("updated_at", mode="before")
    @classmethod
    def timestamp_string(cls, value):
        if value is not None and (not isinstance(value, str) or "T" not in value):
            raise ValueError("Use the policy's updatedAt timestamp.")
        return value


class PolicyBulkInput(PolicyPublishInput):
    model_config = ConfigDict(extra="forbid")

    action: Literal["activate", "deactivate", "delete"]
    items: list[PolicyBulkItem] = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def validate_selection(self):
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError("Select each policy only once.")
        if self.action == "delete" and any(item.updated_at is None for item in self.items):
            raise ValueError("Include updatedAt for every policy to delete.")
        return self


class PolicyBulkResult(BaseModel):
    id: UUID
    result: Literal[
        "changed", "unchanged", "not_found", "not_approved", "changed_since_read", "failed"
    ]
