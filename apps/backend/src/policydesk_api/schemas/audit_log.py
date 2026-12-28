from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field

ActorKind = Literal["user", "webhook", "system", "api_key", "unknown"]
AuditCategory = Literal[
    "policies", "labels", "members", "join_codes", "api_keys", "github", "scanner",
    "pull_requests", "reviews", "training", "workspace", "announcements", "audit",
]  # fmt: skip
AuditOutcome = Literal["started", "succeeded", "failed"]


class AuditActor(BaseModel):
    kind: ActorKind
    id: str | None
    name: str
    role: Annotated[str | None, Field(description="Workspace role held when acting.")]


class AuditTarget(BaseModel):
    type: str
    id: str | None
    label: str


class AuditEntry(BaseModel):
    id: str
    occurred_at: Annotated[str, Field(json_schema_extra={"format": "date-time"})]
    actor: AuditActor
    category: AuditCategory
    action: str
    outcome: AuditOutcome
    target: AuditTarget
    details: dict[str, Any]


class AuditLogPage(BaseModel):
    items: list[AuditEntry]
    next_cursor: str | None


class AuditPerson(BaseModel):
    id: str
    name: str


class AuditPeople(BaseModel):
    items: list[AuditPerson]


class AuditCount(BaseModel):
    count: Annotated[int, Field(description="Counted no further than the download limit + 1.")]
    over_limit: bool
