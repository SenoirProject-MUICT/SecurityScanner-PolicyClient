"""Parse bounded scanner records and GitHub annotations without executing or rendering content."""

import io
import json
import re
import stat
import zipfile
import zlib
from typing import Any

ZIP_LIMIT = 1024 * 1024
RECORD_LIMIT = 5 * 1024 * 1024
MAX_FINDINGS = 2000
AUDIT_NAME = "skillscan-audit.jsonl"

_SHA256 = re.compile(r"[a-f0-9]{64}")
_TITLE = re.compile(
    r"skillscan ([A-Za-z0-9][A-Za-z0-9_.-]{0,99}) \((info|low|medium|high|critical)\)"
)
_EXIT = re.compile(r"Process completed with exit code \d+\.?")
_VERSION_FIELDS = {"policy_source", "policy_version", "scanner_version", "rulepack_version"}
_SCAN_FIELDS = {
    "kind",
    "entry_point",
    "verdict",
    "reasons",
    "finding_counts",
    "category_counts",
    "file_hashes",
    "content_hash",
    "policy_hash",
    *_VERSION_FIELDS,
}
_METADATA_FIELDS = {
    "timestamp",
    "caller",
    "review_item_id",
    "suppressions",
    "analyzers",
    "llm_reviews",
    "llm_model_versions",
    "calibration_version",
    "risk_scores",
}


class InvalidScanRecord(ValueError):
    """The archive or its audit record violates the import contract."""


def _unique_object(pairs: list[tuple[str, Any]]) -> dict:
    obj: dict = {}
    for key, value in pairs:
        if key in obj:
            raise InvalidScanRecord("Duplicate JSON field.")
        obj[key] = value
    return obj


def _bad_constant(_: str) -> Any:
    raise InvalidScanRecord("Invalid JSON constant.")


def _text(value: Any, limit: int = 4096) -> bool:
    return (
        isinstance(value, str)
        and len(value) <= limit
        and "\x00" not in value
        and all(not 0xD800 <= ord(char) <= 0xDFFF for char in value)
    )


def _counts(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and len(value) <= 100
        and all(
            _text(key, 100) and key and type(count) is int and 0 <= count <= 2_000_000_000
            for key, count in value.items()
        )
        and sum(value.values()) <= 2_000_000_000
    )


def _valid_metadata(record: dict) -> bool:
    for key in ("timestamp", "caller", "review_item_id", "calibration_version"):
        if record.get(key) is not None and not _text(record[key], 500):
            return False
    if "llm_reviews" in record and (
        type(record["llm_reviews"]) is not int or record["llm_reviews"] < 0
    ):
        return False
    models = record.get("llm_model_versions", [])
    analyzers = record.get("analyzers", [])
    return (
        isinstance(models, list)
        and all(_text(model, 500) for model in models)
        and isinstance(analyzers, list)
        and all(
            isinstance(analyzer, dict)
            and analyzer.keys() <= {"name", "reason", "state"}
            and _text(analyzer.get("name"), 500)
            and _text(analyzer.get("state"), 500)
            and (analyzer.get("reason") is None or _text(analyzer["reason"]))
            for analyzer in analyzers
        )
        and all(
            isinstance(record.get(key, []), list)
            and all(isinstance(item, dict) for item in record.get(key, []))
            for key in ("suppressions", "risk_scores")
        )
    )


def _validated(record: Any) -> dict:
    if (
        not isinstance(record, dict)
        or record.keys() - _SCAN_FIELDS - _METADATA_FIELDS
        or record.get("kind") != "scan"
        or record.get("entry_point") != "ci"
        or record.get("verdict") not in ("allow", "review", "block", "error", "nothing_to_scan")
    ):
        raise InvalidScanRecord("Unrecognized scanner audit record.")
    reasons = record.get("reasons")
    files = record.get("file_hashes")
    if (
        not isinstance(reasons, list)
        or len(reasons) > 100
        or not all(_text(reason) for reason in reasons)
        or not _counts(record.get("finding_counts"))
        or not _counts(record.get("category_counts"))
        or not isinstance(files, dict)
        or not all(
            path and _text(path) and isinstance(digest, str) and _SHA256.fullmatch(digest)
            for path, digest in files.items()
        )
        or not isinstance(record.get("content_hash"), str)
        or not _SHA256.fullmatch(record["content_hash"])
        or any(
            record.get(key) is not None and not _text(record[key], 500)
            for key in _VERSION_FIELDS | {"policy_hash"}
        )
        or not _valid_metadata(record)
    ):
        raise InvalidScanRecord("Invalid scanner audit fields.")
    # Retain only the record fields used by scan import.
    projection = {key: value for key, value in record.items() if key in _SCAN_FIELDS}
    if len(json.dumps(projection, ensure_ascii=False).encode("utf-8")) > RECORD_LIMIT:
        raise InvalidScanRecord("Scanner audit exceeds the normalized size limit.")
    return projection


def parse_record(archive: bytes) -> dict:
    if len(archive) > ZIP_LIMIT:
        raise InvalidScanRecord("Scanner artifact exceeds the compressed size limit.")
    try:
        with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
            entries = zipped.infolist()
            if len(entries) != 1 or entries[0].orig_filename != AUDIT_NAME:
                raise InvalidScanRecord("Unexpected scanner artifact entries.")
            entry = entries[0]
            if (
                entry.file_size > RECORD_LIMIT
                or entry.flag_bits & 1
                or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
            ):
                raise InvalidScanRecord("Invalid audit file in scanner artifact.")
            with zipped.open(entry) as audit:
                data = audit.read(RECORD_LIMIT + 1)
        if len(data) > RECORD_LIMIT:
            raise InvalidScanRecord("Scanner audit exceeds the unpacked size limit.")
        lines = data.decode("utf-8").split("\n")
        if lines[-1] == "":
            lines.pop()
        if len(lines) != 1:
            raise InvalidScanRecord("Expected one scanner audit record.")
        record = json.loads(
            lines[0], object_pairs_hook=_unique_object, parse_constant=_bad_constant
        )
    except InvalidScanRecord:
        raise
    except (
        ValueError,
        zipfile.BadZipFile,
        EOFError,
        OSError,
        RuntimeError,
        RecursionError,
        zlib.error,
    ):
        raise InvalidScanRecord("Unreadable scanner artifact.") from None
    return _validated(record)


def parse_annotations(annotations: list[dict]) -> tuple[list[dict], list[str]]:
    findings: list[dict] = []
    errors: list[str] = []
    for annotation in annotations:
        message = annotation.get("message")
        if not isinstance(message, str):
            continue
        message = message.replace("\x00", "").strip()
        if (
            not message
            or _EXIT.fullmatch(message)
            or message.casefold() == "pending security review"
        ):
            continue
        title = annotation.get("title")
        match = _TITLE.fullmatch(title) if isinstance(title, str) else None
        level = annotation.get("annotation_level")
        if not match:
            if level == "failure" and len(errors) < 10:
                errors.append(message[:4096])
            continue
        start, end = annotation.get("start_line"), annotation.get("end_line")
        path = annotation.get("path")
        if (
            len(findings) >= MAX_FINDINGS
            or not path
            or not _text(path)
            or type(start) is not int
            or type(end) is not int
            or not 0 < start <= end <= 2**31 - 1
        ):
            continue
        summary, _, raw_evidence = message.partition("| evidence:")
        evidence = raw_evidence.strip()
        findings.append(
            {
                "path": path,
                "line_start": start,
                "line_end": end,
                "rule_id": match[1],
                "severity": match[2],
                "level": level if level in ("notice", "warning", "failure") else None,
                "message": summary.strip()[:65536],
                "evidence": evidence[:500] or None,
                "truncated": len(evidence) > 500 or len(summary) > 65536,
            }
        )
    return findings, errors
