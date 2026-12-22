"""Tab counts are true totals: they never stop at PostgREST's 1000-row response cap."""

from policydesk_api.repositories import repository_integrations as repository


class FakeQuery:
    """Rows behind a server that hands out at most 1000 per response."""

    def __init__(self, rows: list[dict]) -> None:
        self.rows, self.window = rows, (0, 999)

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self.rows = [r for r in self.rows if r[column] == value]
        return self

    def order(self, *_args, **_kwargs):
        return self

    def range(self, start, end):
        self.window = (start, min(end, start + 999))
        return self

    def execute(self):
        start, end = self.window
        return type("Response", (), {"data": self.rows[start : end + 1]})()


class FakeClient:
    def __init__(self, rows: list[dict]) -> None:
        self.rows = rows

    def table(self, name):
        assert name == "merge_requests"
        return FakeQuery(self.rows)


def rows(count: int, state: str, workspace: str = "ws") -> list[dict]:
    return [
        {"id": f"{state}-{i}", "repository_id": "repo", "workspace_id": workspace, "state": state}
        for i in range(count)
    ]


def test_the_open_count_covers_more_than_one_response():
    client = FakeClient(rows(1005, "open") + rows(3, "merged") + rows(2, "open", "other"))

    assert len(repository.list_open_request_repository_ids(client, "ws")) == 1005


def test_the_pull_request_list_holds_every_row_the_merged_count_covers():
    client = FakeClient(rows(1005, "merged"))

    assert len(repository.list_review_request_rows(client, "ws", None, "merged")) == 1005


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
    client = type("Client", (), {"table": lambda self, _name: CountQuery(stored)})()

    assert repository.count_merged_request_rows(client, "ws", "shown") == 2
