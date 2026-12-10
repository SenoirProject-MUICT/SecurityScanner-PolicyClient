import re
from datetime import date
from uuid import UUID

_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def reject_nul_bytes(value: str | None) -> str | None:
    if value is not None and "\x00" in value:
        raise ValueError("Input cannot contain NUL characters.")
    return value


def parse_iso_date(value: str | None) -> str | None:
    if value is None:
        return None
    if not _ISO_DATE_RE.match(value):
        raise ValueError("Enter a valid date in YYYY-MM-DD format.")
    try:
        date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("Enter a valid date in YYYY-MM-DD format.") from exc
    return value


def is_valid_uuid(value: str | None) -> bool:
    if not value:
        return False
    try:
        UUID(value)
    except (ValueError, AttributeError, TypeError):
        return False
    return True
