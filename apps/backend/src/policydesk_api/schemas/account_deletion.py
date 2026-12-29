"""Pydantic request and response schemas for KAN-159 delete my account endpoints."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class DeletionBlocker(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["platform_owner", "workspace_owner"]
    workspaceId: str | None = None  # noqa: N815 - public JSON name
    name: str | None = None
    state: Literal["active", "deleted", "purging"] | None = None


class AccountDeletionPreviewResponse(BaseModel):
    canDelete: bool  # noqa: N815 - public JSON name
    blockers: list[dict]
    affectedKeyCount: int  # noqa: N815 - public JSON name
    affectedWorkspaceCount: int  # noqa: N815 - public JSON name
    revision: int


class AccountDeletionConfirmInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    currentPassword: str = Field(min_length=1, repr=False)  # noqa: N815 - public JSON name
    totpCode: str | None = Field(default=None, repr=False)  # noqa: N815 - public JSON name
    revision: int = Field(ge=1)


class AccountDeletionConfirmResponse(BaseModel):
    confirmationToken: str = Field(repr=False)  # noqa: N815 - public JSON name
    expiresAt: str  # noqa: N815 - public JSON name


class AccountDeletionAcceptInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirmationToken: str = Field(  # noqa: N815 - public JSON name
        pattern=r"^[0-9a-f]{64}$", repr=False
    )
    revision: int = Field(ge=1)
    typedConfirmation: Literal["DELETE"]  # noqa: N815 - public JSON name


class AccountDeletionAcceptResponse(BaseModel):
    state: Literal["deleting"]
    statusToken: str = Field(repr=False)  # noqa: N815 - public JSON name
    expiresAt: str  # noqa: N815 - public JSON name


class AccountDeletionStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    statusToken: str = Field(  # noqa: N815 - public JSON name
        pattern=r"^[0-9a-f]{64}$", repr=False
    )


class AccountDeletionStatusResponse(BaseModel):
    state: Literal["deleting", "deleted", "delayed"]
