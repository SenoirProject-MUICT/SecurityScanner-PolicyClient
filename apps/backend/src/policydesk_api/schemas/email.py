"""Request bodies for the email service settings. The login and key are write-only."""

import unicodedata
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    EmailStr,
    Field,
    SecretStr,
)
from pydantic.alias_generators import to_camel

Provider = Literal["brevo", "resend", "ses", "other"]
TlsMode = Literal["starttls", "implicit"]


def _has_control_characters(value: str) -> bool:
    # Line and paragraph separators included: any of these could start a new header or command.
    return any(unicodedata.category(char) in ("Cc", "Cs", "Zl", "Zp") for char in value)


def _no_controls(value):
    text = value.get_secret_value() if isinstance(value, SecretStr) else value
    if _has_control_characters(text):
        raise ValueError("Remove line breaks and other control characters.")
    return value


def _one_address(value):
    # Checked before EmailStr, which would quietly accept "Name <address>" and trim line breaks.
    if isinstance(value, str) and (
        _has_control_characters(value) or any(char.isspace() or char in "<>" for char in value)
    ):
        raise ValueError("Enter one email address.")
    return value


Name = Annotated[str, AfterValidator(_no_controls), AfterValidator(str.strip), Field(min_length=1)]
ShortName = Annotated[Name, Field(max_length=80)]
Address = Annotated[EmailStr, BeforeValidator(_one_address)]
Username = Annotated[SecretStr, Field(min_length=1, max_length=256), AfterValidator(_no_controls)]
Secret = Annotated[SecretStr, Field(min_length=1, max_length=1024), AfterValidator(_no_controls)]
Region = Annotated[str, Field(pattern=r"^[a-z]{2}(-gov)?-[a-z]+-[0-9]$", max_length=32)]
Host = Annotated[str, AfterValidator(_no_controls), Field(min_length=1, max_length=253)]
Port = Annotated[int, Field(strict=True, ge=1, le=65535)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", alias_generator=to_camel)


class NewEmailService(_Body):
    provider: Provider
    label: ShortName
    from_email: Address
    from_name: ShortName
    username: Username | None = None
    secret: Secret
    region: Region | None = None
    host: Host | None = None
    port: Port | None = None
    tls_mode: TlsMode | None = None
    current_password: SecretStr = Field(min_length=1, max_length=1024)


class EmailServiceChange(_Body):
    """What is left out, or null, stays as it is."""

    revision: int = Field(strict=True, ge=1, le=2**31 - 1)
    provider: Provider | None = None
    label: ShortName | None = None
    from_email: Address | None = None
    from_name: ShortName | None = None
    username: Username | None = None
    secret: Secret | None = None
    region: Region | None = None
    host: Host | None = None
    port: Port | None = None
    tls_mode: TlsMode | None = None
    current_password: SecretStr = Field(min_length=1, max_length=1024)


class TestEmailRequest(_Body):
    """The recipient is always the signed-in owner's own address, so there is none to give."""

    revision: int = Field(strict=True, ge=1, le=2**31 - 1)
    generation: int = Field(strict=True, ge=1, le=2**31 - 1)
    current_password: SecretStr = Field(min_length=1, max_length=1024)


class ActiveEmailService(_Body):
    service_id: UUID | None
    test_id: UUID | None = None
    generation: int = Field(strict=True, ge=1, le=2**31 - 1)
