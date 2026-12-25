"""Reading a workspace's audit log. Only its active owner and security admins may."""

import base64
import binascii
import json
import logging
import tempfile
import threading
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import IO

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import require_security_admin_or_owner
from policydesk_api.core.rate_limit import (
    RateLimiter,
    get_audit_count_limiter,
    get_audit_export_limiter,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import audit_log as repository
from policydesk_api.services.training_formats import csv_cell, csv_line

logger = logging.getLogger("policydesk.api.audit_log")

_PERMISSION = "Only security admins and owners can read the audit log."
EXPORT_PAGE_SIZE = 1000
_SPOOL_BYTES = 5 * 1024 * 1024  # a larger file is built on disk
CSV_HEADER = [
    "UTC time", "person", "person ID", "role", "kind", "action", "outcome", "target", "target ID",
    "before", "after", "details", "entry ID",
]  # fmt: skip

_limit_lock = threading.Lock()


def _require_reader(user: AuthenticatedUser, workspace_id: str) -> None:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _PERMISSION)


def encode_cursor(row: dict) -> str:
    return base64.urlsafe_b64encode(f"{row['occurred_at']}|{row['id']}".encode()).decode()


def decode_cursor(cursor: str) -> tuple[str, int]:
    try:
        stamp, row_id = base64.urlsafe_b64decode(cursor.encode()).decode().split("|")
        datetime.fromisoformat(stamp)
        if not (row_id.isdecimal() and int(row_id) < 2**63):
            raise ValueError("id out of range")
        return stamp, int(row_id)
    except (ValueError, binascii.Error) as error:
        raise HTTPException(status_code=422, detail="Invalid cursor.") from error


def _timestamp(value: str) -> str:
    return datetime.fromisoformat(value).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _rpc_params(workspace_id: str, filters: dict) -> dict:
    return {"p_workspace_id": workspace_id, **{f"p_{key}": value for key, value in filters.items()}}


def _entry(row: dict) -> dict:
    return {
        "id": str(row["id"]),
        "occurred_at": _timestamp(row["occurred_at"]),
        "actor": {
            "kind": row["actor_kind"],
            "id": row["actor_id"],
            "name": row["actor_name"],
            "role": row["actor_role"],
        },
        "category": row["category"],
        "action": row["action"],
        "outcome": row["outcome"],
        "target": {
            "type": row["target_type"],
            "id": row["target_id"],
            "label": row["target_label"],
        },
        "details": row["details"],
    }


def list_entries(
    user: AuthenticatedUser, workspace_id: str, filters: dict, cursor: str | None, limit: int
) -> dict:
    _require_reader(user, workspace_id)
    params = _rpc_params(workspace_id, filters)
    if cursor is not None:
        params["p_after_occurred_at"], params["p_after_id"] = decode_cursor(cursor)
    rows = repository.list_entries(user.supabase, {**params, "p_limit": limit + 1})
    page = rows[:limit]
    return {
        "items": [_entry(row) for row in page],
        "next_cursor": encode_cursor(page[-1]) if len(rows) > limit else None,
    }


def get_entry(user: AuthenticatedUser, workspace_id: str, entry_id: int) -> dict:
    _require_reader(user, workspace_id)
    row = repository.get_entry(user.supabase, workspace_id, entry_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Audit log entry not found.")
    if row["outcome"] == "started":
        # As in the list, a finished operation is shown by its outcome.
        row = repository.get_outcome(user.supabase, workspace_id, row["operation_id"]) or row
    return _entry(row)


def _extent(user: AuthenticatedUser, params: dict) -> dict:
    """The matching entries, counted no further than one past what a download holds."""
    limit = get_settings().audit_export_max_rows
    return repository.extent(user.supabase, {**params, "p_limit": limit + 1})


def count_entries(user: AuthenticatedUser, workspace_id: str, filters: dict) -> dict:
    _require_reader(user, workspace_id)
    _reserve(
        get_audit_count_limiter(),
        f"{workspace_id}:{user.id}",
        get_settings().audit_count_limit,
        "Too many audit log counts. Try again in a minute.",
    )
    rows = _extent(user, _rpc_params(workspace_id, filters))["rows"]
    return {"count": rows, "over_limit": rows > get_settings().audit_export_max_rows}


def list_people(user: AuthenticatedUser, workspace_id: str) -> dict:
    _require_reader(user, workspace_id)
    return {"items": repository.list_people(user.supabase, workspace_id)}


def _reserve(limiter: RateLimiter, key: str, limit: int, detail: str) -> None:
    with _limit_lock:
        wait = limiter.retry_after(key, limit)
        if wait is not None:
            raise HTTPException(status_code=429, detail=detail, headers={"Retry-After": str(wait)})
        limiter.record(key)


def _json_cell(value: object) -> str:
    return "" if value is None or value == {} else json.dumps(value, ensure_ascii=False)


def _csv_row(row: dict) -> str:
    details = row["details"]
    # "before" and "after" only ever hold changed values; counts, a decision or filters go apart.
    others = {key: value for key, value in details.items() if key not in ("before", "after")}
    cells = [
        _timestamp(row["occurred_at"]),
        row["actor_name"],
        row["actor_id"],
        row["actor_role"],
        row["actor_kind"],
        row["action"],
        row["outcome"],
        row["target_label"],
        row["target_id"],
        _json_cell(details.get("before")),
        _json_cell(details.get("after")),
        _json_cell(others),
        row["id"],
    ]
    return csv_line([csv_cell(cell) for cell in cells])


def _rows(user: AuthenticatedUser, params: dict) -> Iterator[dict]:
    after: dict = {}
    while True:
        page = repository.list_entries(
            user.supabase, {**params, **after, "p_limit": EXPORT_PAGE_SIZE}
        )
        # Only an empty page proves the end: a server may return fewer rows than asked for.
        if not page:
            return
        yield from page
        after = {"p_after_occurred_at": page[-1]["occurred_at"], "p_after_id": page[-1]["id"]}


def _write_file(
    user: AuthenticatedUser, params: dict, counted: int, workspace_id: str
) -> tuple[IO[bytes], int]:
    """The whole CSV, and its size, before any of it is sent. A file that broke off while being
    sent would look complete: the HTTP middleware closes the response normally after an error."""
    file = tempfile.SpooledTemporaryFile(max_size=_SPOOL_BYTES)
    try:
        file.write(csv_line(CSV_HEADER).encode())
        written = 0
        for row in _rows(user, params):
            file.write(_csv_row(row).encode())
            written += 1
        if written < counted:  # the reader lost access part way, say
            logger.error(
                "Audit log export cut short workspace_id=%s rows=%s counted=%s",
                workspace_id,
                written,
                counted,
            )
            raise HTTPException(
                status_code=409, detail="The audit log download was cut short. Try again."
            )
        size = file.tell()
        file.seek(0)
    except BaseException:
        file.close()
        raise
    return file, size


def _chunks(file: IO[bytes]) -> Iterator[bytes]:
    with file:
        while chunk := file.read(64 * 1024):
            yield chunk


def start_download(
    user: AuthenticatedUser, workspace_id: str, filters: dict, request_id: str | None
) -> tuple[Iterator[bytes], int]:
    """Check, record and build a CSV download; returns it with its size. Without its entry,
    nothing is returned."""
    _require_reader(user, workspace_id)
    # Counted before any database work and never given back, so a refused download (413) still
    # uses the allowance and a person cannot make the database count entries over and over.
    _reserve(
        get_audit_export_limiter(),
        f"{workspace_id}:{user.id}",
        get_settings().audit_export_limit,
        "Too many audit log downloads. Try again later.",
    )
    limit = get_settings().audit_export_max_rows
    params = _rpc_params(workspace_id, filters)
    extent = _extent(user, params)
    if extent["rows"] > limit:
        raise HTTPException(
            status_code=413,
            detail=f"More than {limit} entries match. Narrow the filters.",
        )
    # The search words are free text a person typed, so only the fact of a search is kept.
    recorded = {key: value for key, value in filters.items() if key != "q"}
    if "q" in filters:
        recorded["name_search"] = True
    repository.record_export(
        get_admin_client(),
        user.id,
        request_id,
        workspace_id,
        repository.workspace_name(user.supabase, workspace_id),
        {"filters": recorded, "rows": extent["rows"]},
    )
    # p_max_id keeps out this export's own entry and anything written after the count.
    file, size = _write_file(
        user, {**params, "p_max_id": extent["max_id"]}, extent["rows"], workspace_id
    )
    logger.info(
        "Audit log export workspace_id=%s actor_id=%s rows=%s",
        workspace_id,
        user.id,
        extent["rows"],
    )
    return _chunks(file), size
