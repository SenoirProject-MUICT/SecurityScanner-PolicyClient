"""Repository list queries paginate past PostgREST's default 1000-row cap."""

from dataclasses import dataclass

from policydesk_api.repositories import labels, policies

POSTGREST_MAX_ROWS = 1000


@dataclass
class FakeResponse:
    data: list[dict] | None = None
    count: int | None = None


class CappedQuery:
    def __init__(self, rows: list[dict]) -> None:
        self._rows = rows
        self._start = 0
        self._end: int | None = None
        self._count: str | None = None
        self._head = False

    def select(self, *_args, count: str | None = None, head: bool = False):
        self._count = count
        self._head = head
        return self

    def eq(self, column: str, value):
        self._rows = [row for row in self._rows if row.get(column) == value]
        return self

    def in_(self, column: str, values):
        self._rows = [row for row in self._rows if row.get(column) in values]
        return self

    def order(self, *_args, **_kwargs):
        return self

    def range(self, start: int, end: int):
        self._start = start
        self._end = end
        return self

    def execute(self) -> FakeResponse:
        if self._head and self._count == "exact":
            return FakeResponse(data=None, count=len(self._rows))
        end = self._end if self._end is not None else self._start + POSTGREST_MAX_ROWS - 1
        capped_end = min(end, self._start + POSTGREST_MAX_ROWS - 1)
        return FakeResponse(data=self._rows[self._start : capped_end + 1])


class CappedClient:
    def __init__(self, tables: dict[str, list[dict]]) -> None:
        self._tables = tables

    def table(self, name: str) -> CappedQuery:
        return CappedQuery(list(self._tables.get(name, [])))


def test_list_policy_rows_paginates_past_1000_rows():
    client = CappedClient(
        {"policies": [{"id": f"p-{i}", "workspace_id": "w1"} for i in range(1006)]}
    )

    rows = policies.list_policy_rows(client, "w1")

    assert len(rows) == 1006
    assert rows[-1]["id"] == "p-1005"


def test_list_label_rows_paginates_past_1000_rows():
    client = CappedClient(
        {"policy_labels": [{"id": f"l-{i}", "workspace_id": "w1"} for i in range(1006)]}
    )

    rows = labels.list_label_rows(client, "w1")

    assert len(rows) == 1006
    assert rows[-1]["id"] == "l-1005"


def test_list_activity_and_approval_event_rows_paginate_past_1000_rows():
    client = CappedClient(
        {
            "policy_activity": [{"id": f"a-{i}", "workspace_id": "w1"} for i in range(1006)],
            "policy_approval_events": [
                {"id": f"e-{i}", "workspace_id": "w1", "policy_id": "p1"} for i in range(1006)
            ],
        }
    )

    assert len(policies.list_activity_rows(client, "w1")) == 1006
    assert len(policies.list_approval_event_rows(client, "w1", "p1")) == 1006


def test_count_active_writers_uses_exact_count_past_1000_rows():
    client = CappedClient(
        {
            "workspace_memberships": [
                {
                    "id": f"m-{i}",
                    "workspace_id": "w1",
                    "role": "owner" if i == 0 else "security_admin",
                    "status": "active",
                }
                for i in range(1006)
            ]
        }
    )

    assert policies.count_active_writers(client, "w1") == 1006
