"""Request and response schemas for KAN-163 two-step sign-in and 24h assisted recovery."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr
from pydantic.alias_generators import to_camel

MfaMethod = Literal["totp", "backup_code"]
ConfirmationAction = Literal["enroll", "replace", "backup_codes", "disable"]
VerificationMethod = Literal["in_person", "directory_phone", "manager_hr", "secondary_channel"]
RecoveryState = Literal["scheduled", "cancelled", "applying", "completed"]


class _StrictModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class StartEnrollmentInput(_StrictModel):
    confirmation_token: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$", repr=False)


class ConfirmEnrollmentInput(_StrictModel):
    enrollment_id: UUID
    code: str = Field(min_length=6, max_length=12, repr=False)


class StepUpVerifyInput(_StrictModel):
    code: str = Field(min_length=1, max_length=32, repr=False)
    method: MfaMethod = "totp"


class ActionConfirmationInput(_StrictModel):
    action: ConfirmationAction
    current_password: SecretStr = Field(min_length=1, max_length=1024)
    code: str | None = Field(default=None, min_length=1, max_length=32, repr=False)
    method: MfaMethod = "totp"


class ProofInput(_StrictModel):
    code: str | None = Field(default=None, min_length=1, max_length=32, repr=False)
    confirmation_token: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$", repr=False)


class PendingVerifyInput(_StrictModel):
    pending_token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)
    method: MfaMethod = "totp"
    code: str = Field(min_length=1, max_length=32, repr=False)


class PendingCancelInput(_StrictModel):
    pending_token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)


class PendingEnrollConfirmInput(_StrictModel):
    pending_token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)
    enrollment_id: UUID
    code: str = Field(min_length=6, max_length=12, repr=False)


class MfaHelpInput(_StrictModel):
    email: EmailStr


class RecoveryVetoInput(_StrictModel):
    cancel_token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)


class UserCancelRecoveryInput(_StrictModel):
    case_id: UUID
    revision: int | None = Field(default=None, ge=1)
    reason: str | None = Field(default=None, max_length=500)


class WorkspaceMfaInput(_StrictModel):
    required: bool


class RecoveryLookupInput(_StrictModel):
    email: EmailStr
    current_password: SecretStr = Field(min_length=1, max_length=1024)
    totp_code: str | None = Field(default=None, min_length=6, max_length=12, repr=False)


class CreateRecoveryInput(_StrictModel):
    target_user_id: UUID
    confirmation_token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)
    verification_method: VerificationMethod
    reason: str = Field(min_length=3, max_length=500)
    identity_checked: Literal[True]
    contact_notified: Literal[True]


class OwnerCancelRecoveryInput(_StrictModel):
    reason: str | None = Field(default=None, max_length=500)
    revision: int | None = Field(default=None, ge=1)
