from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


class Delivery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    delivery: Literal["email", "copy"]


class Create(Delivery):
    email: EmailStr

    @field_validator("email", mode="before")
    @classmethod
    def mailbox(cls, value):
        if not isinstance(value, str) or len(value.strip()) > 254 or "<" in value or ">" in value:
            raise ValueError("Enter one email address.")
        return value.strip()


class Rotate(Delivery):
    expectedGeneration: int = Field(strict=True, ge=1, le=2147483647)


class Proof(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)


ServiceName = Literal["Brevo", "Resend", "Amazon SES", "Other"]


class InviteEmail(BaseModel):
    state: Literal["off", "available"]
    service: ServiceName | None


class InviteDelivery(BaseModel):
    state: Literal["none", "queued", "sending", "submitted", "failed", "cancelled"]
    service: ServiceName | None
    failureCode: str | None
    updatedAt: str | None


class Invite(BaseModel):
    id: UUID
    workspaceId: UUID
    email: str
    role: Literal["reviewer"]
    status: Literal["pending", "expired", "cancelled", "accepted"]
    generation: int
    createdAt: str
    expiresAt: str
    delivery: InviteDelivery


class InvitePage(BaseModel):
    items: list[Invite]
    nextCursor: UUID | None


class MembersReply(BaseModel):
    members: list[dict]
    canManage: bool
    emailInvites: InvitePage | None = Field(
        default=None, description="Only for the active workspace owner."
    )
    inviteEmail: InviteEmail | None = Field(
        default=None, description="Only for the active workspace owner."
    )


class Issued(BaseModel):
    invite: Invite
    inviteUrl: str


class Preview(BaseModel):
    workspaceName: str
    inviterName: str
    maskedEmail: str
    expiresAt: str
    role: Literal["reviewer"]


class Joined(BaseModel):
    success: Literal[True]
    workspaceId: UUID
