"""Tab counts and lists are complete: past PostgREST's 1000-row cap, and while rows arrive."""

from datetime import UTC, datetime, timedelta

from policydesk_api.repositories import repository_integrations as repository


class FakeQuery:
    """Rows behind a server that hands out at most 1000 per response."""

    def __init__(self, client: "FakeClient") -> None:
        self.client, self.rows = client, list(client.rows)
        self.ordering: list[tuple[str, bool]] = []
        self.start, self.size = 0, 1000

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self.rows = [r for r in self.rows if r[column] == value]
        return self

    def gt(self, column, value):
        self.rows = [r for r in self.rows if r[column] > value]
        return self

    def order(self, column, desc=False):
        self.ordering.append((column, desc))
        return self

    def range(self, start, end):
        self.start, self.size = start, min(end - start + 1, 1000)
        return self

    def limit(self, size):
        self.size = min(size, 1000)
        return self

    def execute(self):
        for column, desc in reversed(self.ordering):
            self.rows.sort(key=lambda r: r[column], reverse=desc)
        data = self.rows[self.start : self.start + self.size]
        self.client.after_read()
        return type("Response", (), {"data": data})()


class FakeClient:
    def __init__(self, rows: list[dict], arriving: list[dict] | None = None) -> None:
        self.rows, self.arriving = list(rows), list(arriving or [])

    def after_read(self) -> None:
        """Rows that are imported while a read is between two pages."""
        self.rows, self.arriving = self.rows + self.arriving, []

    def table(self, name):
        assert name == "merge_requests"
        return FakeQuery(self)


def row(key: str, state: str, minute: int, workspace: str = "ws") -> dict:
    updated = datetime(2026, 12, 1, tzinfo=UTC) + timedelta(minutes=minute)
    return {
        "id": key,
        "repository_id": "repo",
        "workspace_id": workspace,
        "state": state,
        "provider_updated_at": updated.isoformat(),
    }


def rows(count: int, state: str, workspace: str = "ws") -> list[dict]:
    return [row(f"{workspace}-{state}-{i:05d}", state, i, workspace) for i in range(count)]


def test_the_open_count_covers_more_than_one_response():
    client = FakeClient(rows(1005, "open") + rows(3, "merged") + rows(2, "open", "other"))

    assert len(repository.list_open_request_repository_ids(client, "ws")) == 1005


def test_the_pull_request_list_holds_every_row_newest_first():
    client = FakeClient(rows(1005, "merged"))

    found = repository.list_review_request_rows(client, "ws", None, "merged")

    assert [r["id"] for r in found] == [f"ws-merged-{i:05d}" for i in reversed(range(1005))]


def test_a_merge_imported_between_two_pages_repeats_and_drops_nothing():
    stored = rows(1005, "merged")
    # The newest pull request there is, so it would go to the top of a list ordered by time.
    client = FakeClient(stored, arriving=[row("ws-merged-new", "merged", 9000)])

    found = [r["id"] for r in repository.list_review_request_rows(client, "ws", None, "merged")]

    assert len(found) == len(set(found))
    assert {r["id"] for r in stored} <= set(found)


class CountQuery(FakeQuery):
    """A head count: the filters narrow the rows and only their number comes back."""

    def execute(self):
        return type("Response", (), {"count": len(self.rows), "data": []})()


def test_the_merged_count_covers_only_the_connection_the_tab_shows():
    def merged(connection: str, workspace: str = "ws") -> dict:
        return {
            "workspace_id": workspace,
            "state": "merged",
            "repositories.is_linked": True,
            "repositories.connection_id": connection,
        }

    stored = [merged("shown"), merged("shown"), merged("other"), merged("shown", "elsewhere")]
    client = FakeClient(stored)
    client.table = lambda _name: CountQuery(client)

    assert repository.count_merged_request_rows(client, "ws", "shown") == 2
