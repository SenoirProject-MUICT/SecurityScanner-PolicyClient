"""The scanner's read of the policies table: explicit columns, two statuses, keyset paging and a
row guard that fails instead of truncating."""

import pytest

from policydesk_api.repositories import policies as repository
from policydesk_api.repositories.pagination import ResponseTooLargeError, TooManyRowsError


class FakeQuery:
    """A PostgREST query builder over a list of rows: just enough of select/eq/in_/gt/order/limit."""

    def __init__(self, rows: list[dict], log: list, cap: int | None = None) -> None:
        self.rows, self.log, self.cap = rows, log, cap
        self.columns = "*"
        self.filters: list[tuple] = []
        self.ordering: list[str] = []
        self.size: int | None = None

    def select(self, columns, **_kwargs):
        self.columns = columns
        return self

    def eq(self, column, value):
        self.filters.append(("eq", column, value))
        return self

    def in_(self, column, values):
        self.filters.append(("in", column, tuple(values)))
        return self

    def gt(self, column, value):
        self.filters.append(("gt", column, value))
        return self

    def order(self, column, **_kwargs):
        self.ordering.append(column)
        return self

    def limit(self, size):
        self.size = size
        return self

    def execute(self):
        rows = self.rows
        for kind, column, value in self.filters:
            if kind == "eq":
                rows = [r for r in rows if r[column] == value]
            elif kind == "in":
                rows = [r for r in rows if r[column] in value]
            else:
                rows = [r for r in rows if r[column] > value]
        # A server may return fewer rows than asked for (PostgREST's max-rows setting).
        size = self.size if self.cap is None else min(self.size, self.cap)
        rows = sorted(rows, key=lambda r: r["id"])[:size]
        self.log.append(self)
        return type("Response", (), {"data": [{c: r[c] for c in self.wanted(r)} for r in rows]})()

    def wanted(self, row):
        return row if self.columns == "*" else self.columns.split(",")


class FakeClient:
    def __init__(self, rows: list[dict], cap: int | None = None) -> None:
        self.rows, self.queries, self.cap = rows, [], cap

    def table(self, name):
        assert name == "policies"
        return FakeQuery(self.rows, self.queries, self.cap)


def make_rows(count: int, workspace: str = "ws", status: str = "active") -> list[dict]:
    return [
        {
            c: v
            for c, v in zip(
                repository.SCANNER_COLUMNS.split(","),
                [f"{i:06d}", workspace, 1, "n", "d", [], status, "medium", None, None, "t"],
                strict=True,
            )
        }
        for i in range(count)
    ]


def test_it_selects_explicit_columns_for_one_workspace_and_two_statuses_in_id_order():
    client = FakeClient(make_rows(3) + make_rows(2, "other") + make_rows(2, status="draft"))

    rows = repository.list_scanner_policy_rows(client, "ws", 100)

    assert [r["id"] for r in rows] == ["000000", "000001", "000002"]
    query = client.queries[0]
    assert query.columns != "*" and "*" not in query.columns
    assert "owner_id" not in query.columns and "created_by" not in query.columns
    assert ("eq", "workspace_id", "ws") in query.filters
    assert ("in", "status", ("active", "inactive")) in query.filters
    assert query.ordering == ["id"]


def test_it_reads_inactive_but_never_draft_pending_or_rejected():
    rows = (
        make_rows(1, status="inactive")
        + [{**r, "id": f"d{r['id']}"} for r in make_rows(1, status="draft")]
        + [{**r, "id": f"p{r['id']}"} for r in make_rows(1, status="pending")]
        + [{**r, "id": f"r{r['id']}"} for r in make_rows(1, status="rejected")]
    )

    result = repository.list_scanner_policy_rows(FakeClient(rows), "ws", 100)

    assert [r["status"] for r in result] == ["inactive"]


def test_it_pages_with_a_keyset_so_a_change_between_pages_cannot_skip_a_row(monkeypatch):
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)
    client = FakeClient(make_rows(25))

    rows = repository.list_scanner_policy_rows(client, "ws", 100)

    assert [r["id"] for r in rows] == [f"{i:06d}" for i in range(25)]
    assert len(client.queries) == 4  # 10, 10, 5, and the empty page that proves the end
    assert [q.size for q in client.queries] == [10, 10, 10, 10]
    assert ("gt", "id", "000009") in client.queries[1].filters
    assert ("gt", "id", "000019") in client.queries[2].filters
    assert ("gt", "id", "000024") in client.queries[3].filters


def test_a_server_that_caps_a_response_below_the_page_size_does_not_hide_rows(monkeypatch):
    """Hosted PostgREST can be configured with a lower max-rows than the 1,000 asked for. A short
    page is then not the last page: only an empty one is."""
    client = FakeClient(make_rows(600), cap=500)

    rows = repository.list_scanner_policy_rows(client, "ws", 5000)

    assert [r["id"] for r in rows] == [f"{i:06d}" for i in range(600)]
    assert len(client.queries) == 3  # 500, 100, then empty


def test_the_row_limit_still_applies_when_the_server_caps_responses():
    client = FakeClient(make_rows(600), cap=200)

    with pytest.raises(TooManyRowsError):
        repository.list_scanner_policy_rows(client, "ws", 450)

    assert len(client.queries) == 3  # 200, 200, 200 -> 600 > 450, no further reads


def test_it_stops_after_a_page_that_ends_exactly_on_the_boundary(monkeypatch):
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)
    client = FakeClient(make_rows(20))

    assert len(repository.list_scanner_policy_rows(client, "ws", 100)) == 20
    assert len(client.queries) == 3  # the empty third page is what proves there is no more


def test_exactly_the_limit_is_allowed_and_one_more_raises(monkeypatch):
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)

    assert len(repository.list_scanner_policy_rows(FakeClient(make_rows(25)), "ws", 25)) == 25
    with pytest.raises(TooManyRowsError) as refused:
        repository.list_scanner_policy_rows(FakeClient(make_rows(26)), "ws", 25)
    assert refused.value.limit == 25


def test_it_stops_reading_once_the_limit_is_passed(monkeypatch):
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)
    client = FakeClient(make_rows(500))

    with pytest.raises(TooManyRowsError):
        repository.list_scanner_policy_rows(client, "ws", 25)

    assert len(client.queries) == 3  # not 50 pages


def test_the_real_page_size_is_not_above_what_postgrest_returns():
    assert repository.SCANNER_PAGE_SIZE == 1000


# ---- stopping early when the snapshot cannot fit ------------------------------------------------


def big_rows(count: int, description_bytes: int, character: str = "x") -> list[dict]:
    rows = make_rows(count)
    for row in rows:
        row["description"] = character * description_bytes
    return rows


def test_it_stops_reading_once_the_text_read_so_far_cannot_fit_in_the_byte_limit(monkeypatch):
    """5,000 policies of 10,000 characters would be 50 MB. The first page already proves the
    snapshot is over 1.5 MiB, so no further page is read."""
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)
    client = FakeClient(big_rows(500, 10_000))

    with pytest.raises(ResponseTooLargeError) as refused:
        repository.list_scanner_policy_rows(client, "ws", 5000, max_bytes=50_000)

    assert refused.value.limit == 50_000
    assert len(client.queries) == 1  # 10 rows x 10,000 bytes is already past 50,000


def test_the_byte_check_counts_utf8_bytes_not_characters(monkeypatch):
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)
    thai = big_rows(100, 1_000, "ก")  # 3 bytes each: 3,000 bytes a row, 30,000 a page

    with pytest.raises(ResponseTooLargeError):
        repository.list_scanner_policy_rows(FakeClient(thai), "ws", 5000, max_bytes=25_000)
    assert (
        len(repository.list_scanner_policy_rows(FakeClient(thai[:5]), "ws", 5000, max_bytes=25_000))
        == 5
    )


def test_text_that_fits_is_never_refused_by_the_early_check(monkeypatch):
    """The early check is a lower bound, so it never refuses a snapshot that would fit; the exact
    size is checked on the finished body."""
    monkeypatch.setattr(repository, "SCANNER_PAGE_SIZE", 10)
    rows = big_rows(25, 100)

    result = repository.list_scanner_policy_rows(FakeClient(rows), "ws", 5000, max_bytes=2_600)

    assert len(result) == 25  # 25 x (100 + a few bytes of name) is under 2,600


def test_no_byte_limit_means_no_byte_check():
    assert (
        len(repository.list_scanner_policy_rows(FakeClient(big_rows(30, 5_000)), "ws", 5000)) == 30
    )
