from pydantic import BaseModel, ConfigDict, Field

from policydesk_api.schemas.policy import PolicyStatus, _to_camel


class PolicyReadConfirmationSettingInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")

    required: bool


class PolicyReadConfirmationSettingResponse(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    workspace_id: str
    required: bool
    read_confirmation_version: int = Field(ge=1)


class PolicyReadConfirmInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")

    expected_version: int = Field(ge=1, le=2_147_483_647)


class PolicyReadConfirmResponse(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    workspace_id: str
    policy_version: int = Field(ge=1)
    confirmed_at: str
    already_confirmed: bool


class MyPolicyReadConfirmationState(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    confirmed: bool
    confirmed_version: int | None = None
    confirmed_at: str | None = None
    needs_confirmation: bool


class PolicyReadConfirmationStateResponse(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    workspace_id: str
    required: bool
    status: PolicyStatus
    read_confirmation_version: int = Field(ge=1)
    mine: MyPolicyReadConfirmationState


class PolicyReaderEntry(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    user_id: str
    display_name: str
    role: str
    avatar_url: str | None = None
    confirmed_version: int | None = None
    confirmed_at: str | None = None


class PolicyReadConfirmationsReportResponse(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    workspace_id: str
    required: bool
    status: PolicyStatus
    read_confirmation_version: int = Field(ge=1)
    confirmed_count: int = Field(ge=0)
    total_count: int = Field(ge=0)
    confirmed: list[PolicyReaderEntry]
    pending: list[PolicyReaderEntry]


class PolicyReadRemindResponse(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    policy_id: str
    workspace_id: str
    read_confirmation_version: int = Field(ge=1)
    reminded_count: int = Field(ge=0)
    pending_count: int = Field(ge=0)
    next_remind_at: str | None = None
