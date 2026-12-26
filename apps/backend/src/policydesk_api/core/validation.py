import re
from datetime import date
from uuid import UUID

_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _has_surrogate(value: str) -> bool:
    return any(0xD800 <= ord(char) <= 0xDFFF for char in value)


def reject_nul_bytes(value: str | None) -> str | None:
    if value is None:
        return None
    if "\x00" in value:
        raise ValueError("Input cannot contain NUL characters.")
    if _has_surrogate(value):
        raise ValueError("Input contains an unsupported character.")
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
