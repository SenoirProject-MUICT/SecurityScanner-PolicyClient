from pydantic import BaseModel, ConfigDict, Field, field_validator

from policydesk_api.core.api_keys import DEFAULT_EXPIRY_DAYS, MAX_EXPIRY_DAYS
from policydesk_api.core.validation import reject_nul_bytes


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class ApiKeyInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    name: str = Field(min_length=1, max_length=200)
    scopes: list[str] | None = Field(default=None, max_length=10)
    # Every key expires: left out means the default; null, a number outside the range, `true` (which
    # would be 1 day) and numeric strings are a 422. Strict, so nothing is coerced into a day count.
    expires_in_days: int = Field(default=DEFAULT_EXPIRY_DAYS, ge=1, le=MAX_EXPIRY_DAYS, strict=True)

    @field_validator("name")
    @classmethod
    def _no_nul_name(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value
