"""Repository data access: deadlock retries and paged reads."""

from types import SimpleNamespace

import pytest
from postgrest.exceptions import APIError

from policydesk_api.repositories import repository_integrations as repository

DEADLOCK = {"code": "40P01", "message": "deadlock detected"}


class Database:
    """Every query fails with the given errors in turn, then succeeds."""

    def __init__(self, *errors: dict, data=None) -> None:
        self.errors = list(errors)
        self.data = [{"id": "row"}] if data is None else data
        self.calls = 0

    def table(self, _name):
        return self

    def rpc(self, _name, _params):
        return self

    def upsert(self, *_args, **_kwargs):
        return self

    def delete(self):
        return self

    def eq(self, *_):
        return self

    def execute(self):
        self.calls += 1
        if self.errors:
            raise APIError(self.errors.pop(0))
        return SimpleNamespace(data=self.data)


# The writes that take the same rows as a disconnect, or are one.
WRITES = {
    "a pull request copy": lambda db: repository.upsert_request_row(db, {"number": 1}),
    "a disconnect": lambda db: repository.delete_connection_row(db, "connection", "workspace"),
    "a replaced installation": lambda db: repository.claim_connection(db, {}),
    "a changed selection": lambda db: repository.mirror_connection_repositories(
        db, "connection", "workspace", []
    ),
}


@pytest.mark.parametrize("write", WRITES.values(), ids=list(WRITES))
def test_a_write_that_loses_a_deadlock_is_tried_again(write):
    db = Database(DEADLOCK)

    write(db)

    assert db.calls == 2


@pytest.mark.parametrize("write", WRITES.values(), ids=list(WRITES))
def test_the_retries_are_bounded(write):
    db = Database(*[DEADLOCK] * 5)

    with pytest.raises(APIError):
        write(db)

    assert db.calls == 3


def test_another_database_error_is_not_retried():
    db = Database({"code": "23505", "message": "duplicate"})

    with pytest.raises(APIError):
        repository.delete_connection_row(db, "connection", "workspace")

    assert db.calls == 1


class Pages:
    """A table read that, like the API, never returns more than 1000 rows at once."""

    def __init__(self, rows: list[dict]) -> None:
        self.rows = rows

    def table(self, _name):
        self.start, self.end = 0, 999
        return self

    def select(self, *_):
        return self

    def eq(self, *_):
        return self

    def order(self, *_):
        return self

    def range(self, start, end):
        self.start, self.end = start, end
        return self

    def execute(self):
        end = min(self.end + 1, self.start + 1000)
        return SimpleNamespace(data=self.rows[self.start : end])


@pytest.mark.parametrize("connection", [None, "connection"])
def test_every_repository_is_listed_past_the_api_row_limit(connection):
    rows = [{"id": str(number)} for number in range(2500)]

    assert repository.list_repository_rows(Pages(rows), "workspace", connection) == rows


def test_a_bulk_update_can_be_held_to_one_connection():
    filters = []

    class Updates(Database):
        def update(self, _values):
            return self

        def in_(self, *_):
            return self

        def eq(self, column, value):
            filters.append((column, value))
            return self

    repository.update_repository_rows(
        Updates(), ["repo"], "workspace", {}, connection_id="connection"
    )

    assert ("connection_id", "connection") in filters
