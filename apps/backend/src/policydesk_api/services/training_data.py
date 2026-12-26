import base64
import binascii
import logging
import threading
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings as app_settings
from policydesk_api.core.downloads import whole_file
from policydesk_api.core.permissions import require_owner, require_security_admin_or_owner
from policydesk_api.core.rate_limit import get_training_download_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import training as repository
from policydesk_api.schemas.training import TrainingFilters
from policydesk_api.services import training_formats as formats
from policydesk_api.services.training_text import make_visible

logger = logging.getLogger("policydesk.api.training")

_READ_PERMISSION = "Only security admins and owners can access training data."
_OWNER_PERMISSION = "Only the workspace owner can change training data retention."
_RPC_ERROR_STATUS = {"PT403": 403, "PT404": 404, "PT422": 422}


def _call(operation, *args, **kwargs):
    try:
        return operation(*args, **kwargs)
    except APIError as error:
        status = _RPC_ERROR_STATUS.get(error.code or "")
        if status is None:
            raise
        raise HTTPException(status_code=status, detail=error.message) from error


def get_settings(user: AuthenticatedUser, workspace_id: str) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _READ_PERMISSION)
    return repository.get_settings(user.supabase, workspace_id)


def set_retention(user: AuthenticatedUser, workspace_id: str, retention_days: int | None) -> dict:
    require_owner(user.supabase, workspace_id, user.id, _OWNER_PERMISSION)
    saved = _call(repository.set_retention, user.supabase, workspace_id, retention_days)
    logger.info(
        "Training retention saved workspace_id=%s actor_id=%s retention_days=%s",
        workspace_id,
        user.id,
        retention_days,
    )
    return saved


def set_excluded(
    user: AuthenticatedUser, workspace_id: str, sample_id: str, excluded: bool
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _READ_PERMISSION)
    return _call(repository.set_excluded, user.supabase, workspace_id, sample_id, excluded)


# --- reads --------------------------------------------------------------------------------

# File text returned inside one detail answer (bytes). Files past it are read one at a time.
DETAIL_TEXT_BUDGET = 2 * 1024 * 1024
_EXPORT_SAMPLE_PAGE = 50
_EXPORT_FILE_PAGE = 20


def encode_cursor(row: dict, field: str = "decided_at") -> str:
    return base64.urlsafe_b64encode(f"{row[field]}|{row['id']}".encode()).decode()


def decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        stamp, row_id = base64.urlsafe_b64decode(cursor.encode()).decode().split("|")
        datetime.fromisoformat(stamp)
        return stamp, str(UUID(row_id))
    except (ValueError, binascii.Error, UnicodeDecodeError) as error:
        raise HTTPException(status_code=422, detail="Invalid cursor.") from error


def _require_reader(user: AuthenticatedUser, workspace_id: str) -> None:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _READ_PERMISSION)


def _page(rows: list[dict], limit: int, field: str) -> tuple[list[dict], str | None]:
    page = rows[:limit]
    more = encode_cursor(page[-1], field) if len(rows) > limit and page else None
    return page, more


def list_samples(
    user: AuthenticatedUser,
    workspace_id: str,
    filters: TrainingFilters,
    cursor: str | None,
    limit: int,
) -> dict:
    _require_reader(user, workspace_id)
    after = decode_cursor(cursor) if cursor is not None else None
    rows = _call(
        repository.list_samples, user.supabase, workspace_id, filters.to_rpc(), after, limit + 1
    )
    items, next_cursor = _page(rows, limit, "decided_at")
    return {"items": items, "next_cursor": next_cursor}


def summary(user: AuthenticatedUser, workspace_id: str, filters: TrainingFilters) -> dict:
    _require_reader(user, workspace_id)
    return _call(repository.summary, user.supabase, workspace_id, filters.to_rpc())


def _shown(value: str | None) -> str | None:
    return None if value is None else make_visible(value).text


def _present_finding(finding: dict) -> dict:
    return {
        **finding,
        "path": _shown(finding.get("path")),
        "message": _shown(finding.get("message")),
        "evidence": _shown(finding.get("evidence")),
    }


def _present_file(file: dict, findings: list[dict]) -> dict:
    text = file.get("text")
    shown = make_visible(text) if text is not None else None
    return {
        **file,
        "path": _shown(file["path"]),
        "text": shown.text if shown else None,
        "text_omitted": bool(file.get("text_omitted")),
        "invisible_count": shown.invisible_count if shown else 0,
        "hidden_text": shown.hidden_text if shown else None,
        "findings": [_present_finding(f) for f in findings],
    }


def _findings_of(scanner_output: dict, path: str) -> list[dict]:
    return [f for f in scanner_output.get("findings") or [] if f.get("path") == path]


def get_sample(user: AuthenticatedUser, workspace_id: str, sample_id: str) -> dict:
    _require_reader(user, workspace_id)
    sample = _call(
        repository.get_sample, user.supabase, workspace_id, sample_id, DETAIL_TEXT_BUDGET
    )
    output = sample["scanner_output"]
    paths = {file["path"] for file in sample["files"]}
    return {
        "id": sample["id"],
        "repository_full_name": sample["repository_full_name"],
        "pr_number": sample["pr_number"],
        "head_sha": sample["head_sha"],
        "workflow_path": sample["workflow_path"],
        "scanner": {key: value for key, value in output.items() if key != "findings"},
        "answer": {
            "decision": sample["decision"],
            "risk_types": sample["risk_types"],
            "risk_type_version": sample["risk_type_version"],
            "severity": sample["severity"],
            "reason": sample["reason"],
            "reviewer_id": sample["reviewer_id"],
            "reviewer_name": sample["reviewer_name"],
            "decided_at": sample["decided_at"],
            "revision": sample["revision"],
            "disagreement": sample["disagreement"],
        },
        "files": [
            _present_file(file, _findings_of(output, file["path"])) for file in sample["files"]
        ],
        "other_findings": [
            _present_finding(f) for f in output.get("findings") or [] if f.get("path") not in paths
        ],
        "history": sample["events"],
        "links": {
            "pr_url": sample["pr_url"],
            "repository_id": sample["repository_id"],
            "scan_run_id": sample["scan_run_id"],
            "review_id": sample["review_id"],
        },
        "complete": sample["complete"],
        "incomplete_reason": sample["incomplete_reason"],
        "excluded": sample["excluded"],
        "excluded_by": sample["excluded_by"],
        "excluded_by_name": sample["excluded_by_name"],
        "excluded_at": sample["excluded_at"],
        "created_at": sample["created_at"],
        "updated_at": sample["updated_at"],
    }


def get_file(user: AuthenticatedUser, workspace_id: str, sample_id: str, file_id: str) -> dict:
    _require_reader(user, workspace_id)
    file = _call(repository.get_file, user.supabase, workspace_id, sample_id, file_id)
    return _present_file(file, file.pop("findings"))


def list_downloads(
    user: AuthenticatedUser, workspace_id: str, cursor: str | None, limit: int
) -> dict:
    _require_reader(user, workspace_id)
    after = decode_cursor(cursor) if cursor is not None else None
    rows = _call(repository.list_downloads, user.supabase, workspace_id, after, limit + 1)
    items, next_cursor = _page(rows, limit, "created_at")
    return {"items": items, "next_cursor": next_cursor}


# --- downloads ----------------------------------------------------------------------------

_limit_lock = threading.Lock()


@dataclass
class _Sent:
    samples: int = 0
    examples: int = 0
    bytes: int = 0


@dataclass(frozen=True)
class Download:
    format: str
    stream: Iterator[bytes]
    size: int


class _DownloadTooLarge(HTTPException):
    def __init__(self):
        super().__init__(
            status_code=413,
            detail="The file would be larger than one download holds. Narrow the filters.",
        )


def _reserve_download(user: AuthenticatedUser, workspace_id: str) -> None:
    settings = app_settings()
    limiter = get_training_download_limiter()
    key = f"{workspace_id}:{user.id}"
    with _limit_lock:
        wait = limiter.retry_after(key, settings.training_download_limit)
        if wait is not None:
            raise HTTPException(
                status_code=429,
                detail="Too many training data downloads. Try again later.",
                headers={"Retry-After": str(wait)},
            )
        limiter.record(key)


def _samples(user, workspace_id, filters, *, fine_tuning: bool, full: bool) -> Iterator[dict]:
    after = None
    while True:
        page = _call(
            repository.export_samples,
            get_admin_client(),
            user.id,
            workspace_id,
            filters,
            fine_tuning=fine_tuning,
            full=full,
            after=after,
            limit=_EXPORT_SAMPLE_PAGE,
        )
        yield from page
        if len(page) < _EXPORT_SAMPLE_PAGE:
            return
        after = (page[-1]["decided_at"], page[-1]["id"])


def _files(user, workspace_id, sample_id, *, with_text: bool, only_text: bool) -> Iterator[dict]:
    after_path = None
    while True:
        page = _call(
            repository.export_files,
            get_admin_client(),
            user.id,
            workspace_id,
            sample_id,
            after_path=after_path,
            limit=_EXPORT_FILE_PAGE,
            with_text=with_text,
            only_text=only_text,
        )
        yield from page
        if len(page) < _EXPORT_FILE_PAGE:
            return
        after_path = page[-1]["path"]


def _chunks(user, workspace_id, fmt, filters, system, sent: _Sent) -> Iterator[str]:
    fine_tuning = formats.FORMATS[fmt].fine_tuning
    if fmt == "csv":
        yield formats.csv_header()
    for sample in _samples(
        user, workspace_id, filters, fine_tuning=fine_tuning, full=fmt == "full"
    ):
        sent.samples += 1
        if fine_tuning:
            build = formats.FINE_TUNING_LINES[fmt]
            for file in _files(user, workspace_id, sample["id"], with_text=True, only_text=True):
                sent.examples += 1
                yield build(system, sample, file["path"], file["text"])
        elif fmt == "csv":
            paths = sample["file_paths"] or [""]
            for path in paths:
                sent.examples += 1
                yield formats.csv_row(sample, path)
        else:
            record = {key: value for key, value in sample.items() if key != "file_paths"}
            files = _files(user, workspace_id, sample["id"], with_text=True, only_text=False)
            counted = 0

            def counting(files=files):
                nonlocal counted
                for file in files:
                    counted += 1
                    yield file

            yield from formats.full_chunks(record, counting())
            # A sample without files still counts as one record.
            sent.examples += max(counted, 1)


def _finish(download_id: str, status: str, sent: _Sent) -> None:
    try:
        repository.finish_download(
            get_admin_client(), download_id, status, sent.samples, sent.examples, sent.bytes
        )
    except Exception as error:  # the download itself has already ended; only the log is late
        logger.error(
            "Training download log not finished download_id=%s error=%s",
            download_id,
            type(error).__name__,
        )


def _stream(user, workspace_id, fmt, filters, system, download_id: str) -> Iterator[bytes]:
    sent, status = _Sent(), "failed"
    limit = app_settings().training_download_max_bytes
    try:
        for chunk in _chunks(user, workspace_id, fmt, filters, system, sent):
            data = chunk.encode()
            if sent.bytes + len(data) > limit:
                raise _DownloadTooLarge
            sent.bytes += len(data)
            yield data
        status = "completed"
    except _DownloadTooLarge:
        logger.warning("Training download stopped at the size limit download_id=%s", download_id)
        raise
    except Exception as error:
        # Only the error type: messages may quote the data being read.
        logger.error(
            "Training download failed download_id=%s error=%s", download_id, type(error).__name__
        )
        raise
    finally:
        _finish(download_id, status, sent)
        logger.info(
            "Training download %s download_id=%s workspace_id=%s actor_id=%s format=%s "
            "samples=%s examples=%s bytes=%s",
            status,
            download_id,
            workspace_id,
            user.id,
            fmt,
            sent.samples,
            sent.examples,
            sent.bytes,
        )


def start_download(
    user: AuthenticatedUser, workspace_id: str, fmt: str, filters: TrainingFilters
) -> Download:
    """Check, log and open a download. Nothing is logged for a refused download."""
    _require_reader(user, workspace_id)
    # Counted before any database work and never given back, so a request that is then refused
    # (413, or an error) still uses its allowance and a person cannot make the database count
    # samples over and over.
    _reserve_download(user, workspace_id)
    settings = app_settings()
    fine_tuning = formats.FORMATS[fmt].fine_tuning
    wire = filters.to_rpc()
    counts = _call(
        repository.export_count, get_admin_client(), user.id, workspace_id, wire, fine_tuning
    )
    if counts["samples"] > settings.training_download_max_samples:
        raise HTTPException(
            status_code=413,
            detail=(
                f"{counts['samples']} samples match, more than one download holds "
                f"({settings.training_download_max_samples}). Narrow the filters."
            ),
        )
    system = ""
    if fine_tuning:
        catalogue = _call(repository.current_risk_types, user.supabase, workspace_id)
        current = [t for t in catalogue["types"] if not t.get("removed_at")]
        system = formats.instruction(current, catalogue["version"])
    started = _call(
        repository.start_download,
        get_admin_client(),
        user.id,
        workspace_id,
        fmt,
        wire,
        counts["samples"],
        counts["examples"],
    )
    stream = _stream(user, workspace_id, fmt, wire, system, started["id"])
    # Built whole first: the middleware would close a stream that broke as if it were complete.
    return Download(fmt, *whole_file(stream))


def download_day() -> str:
    return datetime.now(UTC).date().isoformat()
