from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class StartGithubAppInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")

    workspace_id: str = Field(min_length=1, max_length=64)
    target: Literal["personal", "organization"] = "personal"
    organization: str | None = Field(default=None, max_length=39)
    confirm_replace: bool = False


class LinkInstallationInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    token: str = Field(min_length=1, max_length=4000)
    installation_id: int


class LinkedRepositoriesInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    # The full set to follow; repositories left out are unlinked.
    repository_ids: list[str] = Field(max_length=1000)


class MergeInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    method: Literal["merge", "squash", "rebase"]
    # The commit the person was looking at: GitHub refuses the merge if the branch has moved since.
    head_sha: str = Field(min_length=7, max_length=64)
    title: str | None = Field(default=None, max_length=256)
    message: str | None = Field(default=None, max_length=65_000)


class ScanAgainInput(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")

    head_sha: str = Field(
        pattern=r"^[0-9a-f]{40}$", description="The full commit SHA shown in the confirmation."
    )


class ScanAgainResult(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    head_sha: str
    run_id: int
    attempt: int
    url: str
    started_by: str


class CompleteGithubLinkInput(BaseModel):
    code: str = Field(min_length=1, max_length=200)
    state: str = Field(min_length=1, max_length=4000)


class StartPlatformGithubAppInput(BaseModel):
    """A platform-wide App setup or explicitly confirmed replacement."""

    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True, extra="forbid")

    target: Literal["personal", "organization"] = "personal"
    organization: str | None = Field(default=None, max_length=39)
    replace: bool = False
    confirm_slug: str | None = Field(default=None, max_length=100)
