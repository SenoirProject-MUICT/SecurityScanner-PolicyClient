"""The scanner's fetch-all read: every active and inactive policy of one workspace, with a
content hash the scanner can use as an ETag.

Key requests use the service-role client, which bypasses row level security, so this module
re-checks what the database was asked for: only the key's own workspace, only reviewed statuses.
The set is never truncated: over the row or byte limit the answer is a 413.
"""

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import HTTPException

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import policies as repository
from policydesk_api.repositories.pagination import ResponseTooLargeError, TooManyRowsError
from policydesk_api.schemas.scanner_policy import ScannerPoliciesResponse, ScannerPolicy

MAX_POLICIES = 5000
# 1.5 MiB: under the 2 MiB the scanner refuses.
MAX_RESPONSE_BYTES = 1_572_864
_STATUSES = frozenset(repository.SCANNER_STATUSES)
_PAGINATED_HINT = "Use the paginated endpoint."


@dataclass(frozen=True)
class PolicySet:
    workspace_id: str
    as_of: str
    policies: list[dict]
    content_hash: str

    @property
    def etag(self) -> str:
        """A weak validator: two full responses for the same policy set differ in `generatedAt`,
        and gzip changes the bytes, so the tag promises equivalence, not identical bytes."""
        return f'W/"{self.content_hash}"'


def _mebibytes(size: int) -> str:
    return f"{size / 1_048_576:g} MiB"


def _too_big(limit: str) -> HTTPException:
    return HTTPException(
        status_code=413,
        detail=f"This workspace has more policies than one response can hold "
        f"(limit {limit}). {_PAGINATED_HINT}",
    )


def _canonical(value: object) -> str:
    """The scanner's canonical JSON, so a later snapshot adapter can reuse the hash."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _enabled(row: dict, as_of: str) -> bool:
    if row["status"] != "active":
        return False
    start, end = row.get("effective_from"), row.get("effective_until")
    return (start is None or start <= as_of) and (end is None or end >= as_of)


def _map(row: dict, as_of: str) -> dict:
    return ScannerPolicy(
        id=row["id"],
        version=row.get("version") or 1,
        name=row["name"],
        description=row.get("description") or "",
        labels=row.get("labels") or [],
        status=row["status"],
        severity=row.get("severity") or "medium",
        enabled=_enabled(row, as_of),
        effective_from=row.get("effective_from"),
        effective_until=row.get("effective_until"),
        updated_at=row["updated_at"],
    ).model_dump(by_alias=True)


def today() -> str:
    return datetime.now(UTC).date().isoformat()


def _digest(as_of: str, policies: list[dict]) -> str:
    return hashlib.sha256(
        _canonical({"asOf": as_of, "policies": policies}).encode("utf-8")
    ).hexdigest()


def load_policy_set(workspace_id: str, as_of: str, enabled_only: bool = False) -> PolicySet:
    try:
        rows = repository.list_scanner_policy_rows(
            get_admin_client(), workspace_id, MAX_POLICIES, MAX_RESPONSE_BYTES
        )
    except TooManyRowsError as error:
        raise _too_big(f"{error.limit}") from error
    except ResponseTooLargeError as error:
        raise _too_big(_mebibytes(error.limit)) from error
    # Defence in depth: the query already filters, but a key request runs without row level
    # security, so a row of another workspace or an unreviewed status is dropped here too.
    kept = [
        r for r in rows if r.get("workspace_id") == workspace_id and r.get("status") in _STATUSES
    ]
    if len(kept) > MAX_POLICIES:
        raise _too_big(f"{MAX_POLICIES}")
    # The 5,000-row and 1.5 MiB limits guard the whole workspace, not the filtered list: the read
    # above is the whole read, and filtering happens only after it. `enabled_only` reuses
    # `_enabled`, so the rule lives in one place.
    ordered = sorted(kept, key=lambda r: r["id"])
    policies = [_map(row, as_of) for row in ordered]
    if enabled_only:
        # The repository's byte check is only a lower bound (names and descriptions), so the
        # exact size is enforced on the rendered body. Measure the unfiltered body before
        # dropping disabled rows: otherwise a workspace whose full snapshot is too large could
        # return 200 with `enabled=true` once the filtered list is small enough. The returned
        # `contentHash` still describes the filtered list.
        render_body(PolicySet(workspace_id, as_of, policies, _digest(as_of, policies)))
        policies = [policy for policy in policies if policy["enabled"]]
    digest = _digest(as_of, policies)
    return PolicySet(workspace_id, as_of, policies, digest)


def render_body(policy_set: PolicySet) -> bytes:
    """The response body as UTF-8 JSON, or a 413 when it is larger than one response may be."""
    payload = ScannerPoliciesResponse.model_validate(
        {
            "workspaceId": policy_set.workspace_id,
            "asOf": policy_set.as_of,
            "generatedAt": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "count": len(policy_set.policies),
            "contentHash": policy_set.content_hash,
            "policies": policy_set.policies,
        }
    )
    body = json.dumps(
        payload.model_dump(by_alias=True), ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    if len(body) > MAX_RESPONSE_BYTES:
        raise _too_big(_mebibytes(MAX_RESPONSE_BYTES))
    return body


# One entity tag: an optional weak marker and a quoted opaque tag, which may contain commas.
_ENTITY_TAG = re.compile(r'(?:W/)?"[^"]*"')


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """RFC 9110 section 13.1.2 If-None-Match with weak comparison.

    ``*`` matches only as the whole field value. Otherwise the value is read as quoted tags, so a
    comma or a ``*`` inside a tag is part of that tag, never a separator or a wildcard; the ``W/``
    prefix is ignored on both sides. Anything that is not a quoted tag matches nothing."""
    if not if_none_match:
        return False
    if if_none_match.strip() == "*":
        return True
    wanted = etag.removeprefix("W/")
    return any(tag.removeprefix("W/") == wanted for tag in _ENTITY_TAG.findall(if_none_match))
