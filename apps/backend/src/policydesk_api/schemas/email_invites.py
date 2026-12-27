from typing import Literal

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
