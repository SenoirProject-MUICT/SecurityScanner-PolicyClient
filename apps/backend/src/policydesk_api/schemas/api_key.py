from pydantic import BaseModel, ConfigDict, Field, field_validator

from policydesk_api.core.validation import reject_nul_bytes


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class ApiKeyInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    name: str = Field(min_length=1, max_length=200)
    scopes: list[str] | None = Field(default=None, max_length=10)
    expires_in_days: int | None = None

    @field_validator("name")
    @classmethod
    def _no_nul_name(cls, value: str) -> str:
        reject_nul_bytes(value)
        return value
