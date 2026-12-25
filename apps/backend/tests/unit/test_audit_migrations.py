"""No later migration may loosen the workspace audit log's table, lock or privileges."""

import re
from pathlib import Path

MIGRATIONS = Path(__file__).parents[2] / "supabase" / "migrations"
CREATED_BY = "20261229000000_workspace_audit_log.sql"

# Anything that changes the table, its triggers, its policy or who may do what with it.
REWRITES = re.compile(
    r"\b(alter|drop|grant|revoke|truncate|update|delete\s+from|create\s+(or\s+replace\s+)?"
    r"(trigger|policy|rule))\b[^;]*\b(workspace_audit_log\w*|prevent_workspace_audit_changes)\b",
    re.IGNORECASE,
)


def statements(path: Path) -> str:
    return re.sub(r"--[^\n]*", "", path.read_text())


def test_the_pattern_sees_a_loosened_lock():
    for loosened in (
        "grant insert on table public.workspace_audit_log to service_role;",
        "alter table public.workspace_audit_log disable trigger workspace_audit_log_no_change;",
        "drop trigger workspace_audit_log_no_truncate on public.workspace_audit_log;",
        "delete from public.workspace_audit_log;",
    ):
        assert REWRITES.search(loosened), loosened


def test_later_migrations_leave_the_log_table_alone():
    later = [path for path in sorted(MIGRATIONS.glob("*.sql")) if path.name > CREATED_BY]
    assert [path.name for path in later if REWRITES.search(statements(path))] == []
