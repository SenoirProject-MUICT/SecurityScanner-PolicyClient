from collections.abc import Callable
from typing import Any

# PostgREST caps a single response at 1000 rows by default.
PAGE_SIZE = 1000


class TooManyRowsError(Exception):
    """A read that must return every row found more than it is allowed to hold. It is raised
    instead of returning a partial list."""

    def __init__(self, limit: int) -> None:
        super().__init__(f"More than {limit} rows.")
        self.limit = limit


class ResponseTooLargeError(Exception):
    """The rows read so far already hold more text than the response may carry, so reading the
    rest cannot help."""

    def __init__(self, limit: int) -> None:
        super().__init__(f"More than {limit} bytes of text.")
        self.limit = limit


def fetch_all_rows(build_query: Callable[[], Any], page_size: int = PAGE_SIZE) -> list[dict]:
    """Read every matching row across PostgREST pages."""
    rows: list[dict] = []
    offset = 0
    while True:
        batch = build_query().range(offset, offset + page_size - 1).execute().data or []
        rows.extend(batch)
        if len(batch) < page_size:
            return rows
        offset += page_size


def fetch_all_rows_by_id(
    build_query: Callable[[], Any], page_size: int = PAGE_SIZE, max_rows: int | None = None
) -> list[dict]:
    """Read every matching row, walking the id rather than an offset: a row that arrives between
    two pages cannot push another one onto a page twice or past the end. Rows come in id order.
    More than ``max_rows`` raises ``TooManyRowsError`` without reading the rest."""
    rows: list[dict] = []
    after: str | None = None
    while True:
        query = build_query().order("id").limit(page_size)
        if after is not None:
            query = query.gt("id", after)
        batch = query.execute().data or []
        rows.extend(batch)
        if max_rows is not None and len(rows) > max_rows:
            raise TooManyRowsError(max_rows)
        # Only an empty page proves the end: a server may return fewer rows than asked for.
        if not batch:
            return rows
        after = batch[-1]["id"]
