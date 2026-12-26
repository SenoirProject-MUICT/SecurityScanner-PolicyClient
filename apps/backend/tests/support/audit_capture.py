"""What the capture tests share: reading only the entries a step added, and refusing one of them."""

import uuid
from contextlib import contextmanager

from tests.integration.test_audit_log import TABLE, entries, sql


def mark(workspace: str) -> int:
    """Everything written after this belongs to the step under test."""
    return max((row["id"] for row in entries(workspace)), default=0)


def added(workspace: str, since: int) -> list[dict]:
    """The entries written since the mark. A covered route never leaves the actor unknown."""
    rows = [row for row in entries(workspace) if row["id"] > since]
    assert not [row["action"] for row in rows if row["actor_kind"] == "unknown"], rows
    return rows


def brief(rows: list[dict]) -> list[tuple]:
    return [(row["action"], row["target_label"], row["details"]) for row in rows]


def one(rows: list[dict], action: str) -> dict:
    assert [row["action"] for row in rows] == [action], brief(rows)
    return rows[0]


@contextmanager
def refusing(workspace: str, action: str):
    """The log refuses this one entry, so the action that needs it has to fail with it."""
    name = f"audit_refuse_{uuid.uuid4().hex[:10]}"
    sql(f"""
        create function public.{name}() returns trigger language plpgsql as $$
        begin raise exception 'audit insert refused'; end; $$;
        create trigger {name} before insert on {TABLE} for each row
          when (new.workspace_id = '{uuid.UUID(workspace)}' and new.action = '{action}')
          execute function public.{name}();
    """)
    try:
        yield
    finally:
        sql(f"drop trigger {name} on {TABLE}; drop function public.{name}();")


def refused(call) -> None:
    """The step did not go through: an error response, or the database's error raised to the test."""
    try:
        response = call()
    except Exception as error:  # an unmapped database error reaches TestClient as an exception
        assert "audit insert refused" in str(error), error
        return
    assert not response.is_success, response.text
