from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator

JoinCode = Field(default=None, min_length=1, max_length=64, repr=False)


class Admission(BaseModel):
    """What lets this account be created: nothing more, an invitation, or a join code."""

    model_config = ConfigDict(extra="forbid")
    kind: Literal["open", "invite", "joinCode"] = "open"
    token: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)
    code: str | None = JoinCode

    @model_validator(mode="after")
    def exactly_its_credential(self):
        if (self.token is not None) != (self.kind == "invite") or (self.code is not None) != (
            self.kind == "joinCode"
        ):
            raise ValueError("Send an invitation token or a join code, matching the kind.")
        return self


class LinkRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr
    admission: Admission

    @model_validator(mode="after")
    def no_invitation(self):
        if self.admission.kind == "invite":
            raise ValueError("An invitation link needs no second link.")
        return self


class LinkToken(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[0-9a-f]{64}$", repr=False)


class Accepted(BaseModel):
    accepted: Literal[True] = True


class LinkPreview(BaseModel):
    admission: Literal["open", "joinCode"]
    expiresAt: str


class Capabilities(BaseModel):
    registration: Literal["open", "inviteOrCode"]
    registrationPolicyAvailable: bool
    emailLinkState: Literal["available", "off", "https_required"]
    passwordRecovery: Literal["email", "contactPlatformOwner"]


class SignedUp(BaseModel):
    user: dict
    session: dict
    workspaceId: UUID | None
    emailVerified: bool
