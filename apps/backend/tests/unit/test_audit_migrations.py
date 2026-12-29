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


# The functions that decide what the log holds, and the later migrations that may replace some of
# them: by exact file name, which ones, and why. Such a file is otherwise checked like any other.
# Replacing or altering any audit function counts; a plain create only counts for the core ones.
REPLACES = re.compile(
    r"\b(?:create\s+or\s+replace\s+function|alter\s+function|create\s+function(?=\s+(?:public\.)?"
    r"(?:prevent_workspace_audit_changes|audit_actor_name|audit_actor|audit_capture"
    r"|record_audit_event)\b))"
    r"\s+(?:public\.)?(prevent_workspace_audit_changes|audit_\w+|record_audit_event)\b",
    re.IGNORECASE,
)
ALLOWED = {
    "20270118000000_workspace_email_invites.sql": (
        {"audit_category", "audit_membership"},
        "KAN-96 adds member.invite_rotated and identifies the invitation in member.joined.",
    ),
    "20261230000000_audit_capture_workspace.sql": (
        {"audit_actor", "audit_actor_name", "audit_category"},
        "Step 3: adds the API key ID to the actor, member.renamed's earlier name and its category.",
    ),
    "20270103050000_policy_export_audit.sql": (
        {"audit_category", "record_audit_event"},
        "Adds policy.exported: its category, and that the server may record it.",
    ),
    "20270105120000_policy_read_confirmations.sql": (
        {"audit_category"},
        "KAN-79: adds policy.read_confirmation_turned_on and policy.read_confirmation_turned_off (built on PR #306).",
    ),
    "20270120000000_scan_again_audit.sql": (
        {"audit_category", "record_audit_event"},
        "KAN-102: adds scanner.rerun_requested: its category, and that the server may record it.",
    ),
    "20270127000000_announcements.sql": (
        {"audit_category"},
        "KAN-122: adds announcement.created, announcement.edited, announcement.ended, and announcement.deleted.",
    ),
    "20270128000000_notification_channels.sql": (
        {"audit_category"},
        "KAN-139: adds channel.connected, channel.replaced, channel.paused, channel.resumed, channel.updated, and channel.disconnected.",
    ),
    "20270202000000_workspace_soft_delete.sql": (
        {"audit_category", "audit_capture", "audit_workspace"},
        "KAN-156: adds workspace.restored/purge_requested/purged categories, allows workspace.purged in audit_capture, and skips duplicate workspace.deleted on purge delete.",
    ),
}


# Ways to get round the lock or the capture without naming the table in one of those statements.
BYPASSES = re.compile(
    "|".join(
        (
            r"\b(insert|merge)\s+into\s+(public\.)?workspace_audit_log\b",
            r"\bgrant\b[^;]*\bon\s+all\s+(tables|sequences|functions|routines)\b",
            r"\bdrop\s+trigger\s+(if\s+exists\s+)?(audit_|workspace_audit_log_)\w*",
            r"\b(disable|enable\s+replica)\s+trigger\s+(all\b|user\b|audit_|workspace_audit_log_)",
            r"\bdrop\s+function\b[^;]*\baudit_\w+[^;]*\bcascade\b",
            r"\bsession_replication_role\b",
        )
    ),
    re.IGNORECASE,
)


def loosens(sql: str, may_replace: frozenset[str] | set[str] = frozenset()) -> bool:
    replaced = {name.lower() for name in REPLACES.findall(sql)}
    return bool(replaced - may_replace or REWRITES.search(sql) or BYPASSES.search(sql))


def test_the_pattern_sees_a_loosened_lock():
    for loosened in (
        "grant insert on table public.workspace_audit_log to service_role;",
        "alter table public.workspace_audit_log disable trigger workspace_audit_log_no_change;",
        "drop trigger workspace_audit_log_no_truncate on public.workspace_audit_log;",
        "delete from public.workspace_audit_log;",
        "insert into public.workspace_audit_log (action) values ('x');",
        "merge into public.workspace_audit_log as log using x on true when matched then delete;",
        "create or replace function public.prevent_workspace_audit_changes() returns trigger",
        "CREATE OR REPLACE FUNCTION audit_actor(out kind text) language sql",
        "create or replace function public.audit_capture (p uuid) returns void",
        "create or replace function public.audit_repository() returns trigger",
        "create or replace function public.audit_actor_label(p uuid) returns text",
        "create or replace function public.record_audit_event(p uuid) returns void",
        "alter function public.audit_capture(uuid) security invoker;",
        "ALTER FUNCTION record_audit_event owner to authenticated;",
        "alter function public.prevent_workspace_audit_changes() rename to old_lock;",
        "grant all on all tables in schema public to service_role;",
        "grant select, insert on all tables in schema public to authenticated;",
        "grant usage on all sequences in schema public to anon;",
        "grant execute on all functions in schema public to authenticated;",
        "alter table public.repositories enable replica trigger audit_repositories;",
        "set session_replication_role = replica;",
        "drop trigger if exists audit_repositories on public.repositories;",
        "alter table public.repositories disable trigger audit_repositories;",
        "alter table public.training_settings disable trigger all;",
        "alter table public.repositories disable trigger user;",
        "drop function public.audit_repository() cascade;",
    ):
        assert loosens(loosened), loosened
    for harmless in (
        "create trigger audit_things after insert on public.things execute function f();",
        "create function public.audit_capture_thing() returns trigger",
        "create or replace function public.keep_title() returns trigger",
        "alter function public.keep_title() owner to postgres;",
        "grant select on public.things to authenticated;",
        "drop trigger keep_title on public.merge_requests;",
        "alter table public.things disable trigger keep_title;",
    ):
        assert not loosens(harmless), harmless


def test_an_allowed_file_may_only_replace_the_functions_named_for_it():
    replaced = "create or replace function public.audit_actor(out kind text) language sql;"
    allowed = {"audit_actor"}
    assert not loosens(replaced, allowed)
    for beyond in (
        "create or replace function public.audit_capture(p uuid) returns void",
        "create or replace function public.audit_actor_name(p uuid) returns text",
        "grant insert on table public.workspace_audit_log to service_role;",
        "drop trigger workspace_audit_log_no_change on public.workspace_audit_log;",
        "insert into public.workspace_audit_log (action) values ('x');",
    ):
        assert loosens(f"{replaced}\n{beyond}", allowed), beyond


def test_later_migrations_leave_the_log_table_alone():
    later = [path for path in sorted(MIGRATIONS.glob("*.sql")) if path.name > CREATED_BY]
    assert set(ALLOWED) <= {path.name for path in later}
    assert [
        path.name
        for path in later
        if loosens(statements(path), ALLOWED.get(path.name, (set(), ""))[0])
    ] == []
