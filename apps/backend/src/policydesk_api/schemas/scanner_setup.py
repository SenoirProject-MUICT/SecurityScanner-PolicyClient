import re
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

# The only characters a generated job.yml may carry in a glob. Anything else (newlines, ":", "#", "$", "{")
# is refused, so a glob can never change the structure of the YAML it is written into.
GLOB_CHARACTERS = re.compile(r"[A-Za-z0-9._@+~/*?\- ]{1,256}")
MAX_GLOBS = 16
# Matching cost grows with every ** in a glob, so a glob may be this deep and hold this many.
MAX_GLOB_FOLDERS = 16
MAX_DOUBLE_STARS = 3
VERSION_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+\- ]{0,63}")


def _check_glob(glob: str) -> str:
    if (
        not GLOB_CHARACTERS.fullmatch(glob)
        or glob != glob.strip()
        or glob.startswith("/")
        or any(part in ("", "..") for part in glob.split("/"))
    ):
        raise ValueError(
            "Use a repository-relative glob such as skills/** (letters, digits and . _ - / * ? only; "
            "no leading /, no .. and no empty folder names)."
        )
    # a/**/**/b means the same as a/**/b.
    parts: list[str] = []
    for part in glob.split("/"):
        if not (part == "**" and parts and parts[-1] == "**"):
            parts.append(part)
    if len(parts) > MAX_GLOB_FOLDERS or parts.count("**") > MAX_DOUBLE_STARS:
        raise ValueError(
            f"Use at most {MAX_GLOB_FOLDERS} folder levels and {MAX_DOUBLE_STARS} ** in one glob."
        )
    return "/".join(parts)


def _check_version_name(version: str) -> str:
    if not VERSION_NAME.fullmatch(version) or version != version.strip():
        raise ValueError("Use 1 to 64 letters, digits, spaces and . _ + - for a version name.")
    return version


Glob = Annotated[str, AfterValidator(_check_glob)]
VersionName = Annotated[str, AfterValidator(_check_version_name)]


class SetupChoices(BaseModel):
    """What the wizard sends. Everything that reaches the generated files is validated here."""

    model_config = ConfigDict(extra="forbid")

    version: VersionName | None = None
    skills: list[Glob] = Field(min_length=1, max_length=MAX_GLOBS)
    knowledge: list[Glob] = Field(min_length=1, max_length=MAX_GLOBS)
    mode: Literal["pr", "full-scan"] = "pr"


class GlobSuggestion(BaseModel):
    glob: str
    count: int
    examples: list[str]
    is_default: bool = False


class SetupSuggestions(BaseModel):
    default_branch: str
    tree_truncated: bool
    skills: list[GlobSuggestion]
    knowledge: list[GlobSuggestion]
    action_available: bool
    unavailable_reason: str | None = None


class GlobMatch(BaseModel):
    glob: str
    count: int
    files: list[str]


class SetupVersion(BaseModel):
    version: str
    pinned_sha: str
    is_default: bool


class SetupFile(BaseModel):
    path: str
    action: Literal["create", "update", "unchanged"]
    content: str
    diff: str | None = None


class SetupPreview(BaseModel):
    version: SetupVersion
    mode: Literal["pr", "full-scan"]
    branch_base: str
    files: list[SetupFile]
    skill_matches: list[GlobMatch]
    knowledge_matches: list[GlobMatch]
    skills_outside: list[str]
    warnings: list[str] = []
    key_notice: str
    key_url: str


class SetupPullRequest(BaseModel):
    number: int
    url: str
    branch: str
    state: Literal["open", "merged", "closed"]
    version: str
    opened_by_name: str | None
    created_at: datetime
    reused: bool = False
    key_url: str


class ScannerVersionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: VersionName
    pinned_sha: Annotated[str, Field(pattern=r"^[0-9a-f]{40}$")]
    notes: Annotated[str | None, Field(max_length=280)] = None
    make_default: bool = False


class ScannerVersionPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    notes: Annotated[str | None, Field(max_length=280)] = None
    make_default: Literal[True] | None = None


class ScannerVersionOut(SetupVersion):
    notes: str | None = None
    created_at: datetime
