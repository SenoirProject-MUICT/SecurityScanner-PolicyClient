"""The workspace audit log: entries can never be changed, the actor cannot be forged, and only active
owners and security admins read them.

Nothing captures the covered tables yet, so these tests write through the explicit function the API
uses, through a scratch table with the same kind of trigger the capture migrations will add, and, for
arranging rows to read, as the database owner.
"""

import csv
import io
import json
import re
import subprocess
import time
import uuid

import httpx
import pytest

from policydesk_api.core.audit_routes import ACTIONS
from tests.conftest import clear_caches
from tests.integration.test_disconnected_repositories import psql_command

TABLE = "public.workspace_audit_log"


def psql(sql: str) -> subprocess.CompletedProcess:
    """Run SQL as the database owner, the strongest access a person can have short of a superuser."""
    return subprocess.run(
        [*psql_command(), "-qtA"], input=sql, capture_output=True, text=True, timeout=60
    )


def sql(statement: str) -> str:
    result = psql(statement)
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def entries(workspace: str) -> list[dict]:
    return json.loads(
        sql(
            "select coalesce(json_agg(entry order by entry.id), '[]') from "
            f"{TABLE} entry where entry.workspace_id = '{uuid.UUID(workspace)}';"
        )
    )


def empty(workspace: str) -> str:
    """Removes what arranging a workspace wrote, so a test sees only its own entries. Only the
    database owner can, by switching the lock off and on again in one transaction."""
    sql(f"""
        begin;
        alter table {TABLE} disable trigger workspace_audit_log_no_change;
        delete from {TABLE} where workspace_id = '{uuid.UUID(workspace)}';
        alter table {TABLE} enable always trigger workspace_audit_log_no_change;
        commit;
    """)
    return workspace


@pytest.fixture
def team(team):
    empty(team.workspace)
    return team


def written_here(workspace: str) -> list[dict]:
    """The entries a test wrote through "record" or the membership probe, without those captured for
    the changes it made to arrange them."""
    return [
        row
        for row in entries(workspace)
        if row["target_id"] == "code-1"
        or row["target_label"].endswith((" insert", " update", " delete"))
    ]


def seed(workspace: str, **values) -> str:
    """One entry written by the database owner, for tests that only read. Returns its id."""
    row = {
        "action": "policy.created",
        "occurred_at": "2026-12-20T10:00:00Z",
        "actor_kind": "user",
        "actor_id": None,
        "actor_name": "Ada",
        "actor_role": "reviewer",
        "outcome": "succeeded",
        "target_type": "policy",
        "target_id": "p-1",
        "target_label": "Passwords",
        "details": {},
        "operation_id": None,
        **values,
        "workspace_id": workspace,
    }
    columns = ", ".join(row)
    return sql(
        f"insert into {TABLE} ({columns}, category) "
        f"select {columns}, public.audit_category(action) "
        f"from jsonb_populate_record(null::{TABLE}, $row${json.dumps(row)}$row$) "
        "returning id;"
    )


def actor_header(kind="user", user_id=None, request_id="req-1") -> dict:
    value = {"kind": kind, "user_id": user_id, "request_id": request_id}
    return {"x-zentra-actor": json.dumps(value)}


def record(rest, workspace: str, action="join_code.revealed", headers=None, **values):
    body = {
        "p_workspace_id": workspace,
        "p_action": action,
        "p_target_type": "join_code",
        "p_target_id": "code-1",
        "p_target_label": "",
        **values,
    }
    return rest.http.post("rpc/record_audit_event", json=body, headers=headers or {})


def read(person, workspace: str, path: str = "", **params):
    return person.get(f"/workspaces/{workspace}/audit-log{path}", params=params)


def items(person, workspace: str, **params) -> list[dict]:
    response = read(person, workspace, **params)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def labels(person, workspace: str, **params) -> list[str]:
    return [item["target"]["label"] for item in items(person, workspace, **params)]


def denied(response) -> None:
    assert response.status_code in (401, 403), response.text
    assert response.json()["code"] == "42501", response.text


def set_role(team, person, role: str) -> None:
    membership = team.admin.membership_in(team.workspace, person)
    response = team.admin.members("set-role", team.workspace, memberId=membership["id"], role=role)
    assert response.status_code == 200, response.text


# --- The lock ------------------------------------------------------------------------------


@pytest.mark.parametrize("role", ["service", "owner", "anon"])
def test_no_api_role_can_write_the_table(team, db, anon, role):
    entry = seed(team.workspace)
    rest = {"service": db, "owner": team.admin.rest, "anon": anon}[role]
    forged = {
        "workspace_id": team.workspace,
        "category": "policies",
        "action": "policy.approved",
        "actor_kind": "user",
        "actor_name": "Forged",
        "target_type": "policy",
    }

    denied(rest.insert("workspace_audit_log", forged))
    denied(
        rest.http.post(
            "workspace_audit_log",
            params={"on_conflict": "id"},
            json=forged,
            headers={"Prefer": "resolution=merge-duplicates"},
        )
    )
    denied(rest.update("workspace_audit_log", {"actor_name": "Changed"}, id=entry))
    denied(rest.delete("workspace_audit_log", id=entry))

    [kept] = entries(team.workspace)
    assert kept["actor_name"] == "Ada"


@pytest.mark.parametrize("role", ["anon", "authenticated", "service_role"])
def test_api_roles_have_no_write_privilege_on_the_table_or_its_sequence(role):
    for privilege in ("INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"):
        assert sql(f"select has_table_privilege('{role}', '{TABLE}', '{privilege}');") == "f", (
            privilege
        )
    for privilege in ("USAGE", "SELECT", "UPDATE"):
        assert (
            sql(f"select has_sequence_privilege('{role}', '{TABLE}_id_seq', '{privilege}');") == "f"
        ), privilege
    for statement in (f"truncate {TABLE};", f"select nextval('{TABLE}_id_seq');"):
        result = psql(f"set role {role}; {statement}")
        assert result.returncode != 0 and "permission denied" in result.stderr, result.stderr


@pytest.mark.parametrize("replica", [False, True], ids=["origin", "replica"])
def test_the_database_owner_cannot_change_entries_while_the_triggers_are_on(team, replica):
    entry = seed(team.workspace)
    mode = "set session_replication_role = replica; " if replica else ""
    for statement in (
        f"update {TABLE} set actor_name = 'Changed' where id = {entry};",
        f"delete from {TABLE} where id = {entry};",
        f"truncate {TABLE};",
        f"insert into {TABLE} overriding system value select * from {TABLE} where id = {entry} "
        "on conflict (id) do update set actor_name = 'Changed';",
    ):
        result = psql(mode + statement)
        assert result.returncode != 0, statement
        assert "audit log cannot be changed" in result.stderr, result.stderr

    [kept] = entries(team.workspace)
    assert kept["actor_name"] == "Ada"


def test_nothing_else_in_the_database_can_reach_the_log_through_a_foreign_key():
    query = (
        "select count(*) from pg_constraint where contype = 'f' and "
        f"(conrelid = '{TABLE}'::regclass or confrelid = '{TABLE}'::regclass);"
    )
    assert sql(query) == "0"


def test_entries_outlive_the_workspace_and_the_person_and_nobody_reads_them(team, db, stack):
    owner = team.admin
    response = record(db, team.workspace, headers=actor_header(user_id=owner.id))
    assert response.status_code == 200, response.text

    # The account goes while it is still a member, so the cascade reaches the membership trigger.
    removed = httpx.delete(
        f"{stack.url}/auth/v1/admin/users/{team.member.id}",
        headers={"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"},
        timeout=20,
    )
    assert removed.is_success, removed.text
    assert owner.members("delete-workspace", team.workspace).status_code == 200

    kept, *cascaded = entries(team.workspace)
    assert (kept["actor_id"], kept["actor_name"]) == (owner.id, "Admin")
    assert [row["action"] for row in cascaded] == [
        "member.removed",
        "join_code.revoked",
        "workspace.deleted",
    ]
    assert read(owner, team.workspace).status_code == 403
    assert owner.rest.select("workspace_audit_log", workspace_id=team.workspace) == []


# --- The actor -----------------------------------------------------------------------------


def test_the_actor_header_reaches_the_database_for_the_service_role(team, db):
    owner = team.admin
    sent = [
        actor_header(user_id=owner.id, request_id="abc123"),
        actor_header("webhook", request_id=None),
        actor_header("system"),
        actor_header("api_key"),
        {},
        {"x-zentra-actor": "not json"},
        {"x-zentra-actor": "[1]"},
        actor_header("superuser", user_id=owner.id),
        actor_header("unknown", user_id=owner.id),
        actor_header("user", user_id="not-a-uuid"),
        actor_header("user", user_id=None),
        actor_header("user", user_id=owner.id, request_id="x" * 200),
    ]
    for headers in sent:
        response = record(db, team.workspace, headers=headers)
        assert response.status_code == 200, f"{headers}: {response.text}"

    rows = entries(team.workspace)
    assert [(row["actor_kind"], row["actor_name"]) for row in rows] == [
        ("user", "Admin"),
        ("webhook", "GitHub"),
        ("system", "System"),
        ("api_key", "API key"),
        *[("unknown", "Unknown")] * 7,
        ("user", "Admin"),
    ]
    assert (rows[0]["actor_id"], rows[0]["request_id"]) == (owner.id, "abc123")
    assert [row["actor_role"] for row in rows] == ["owner", *[None] * 10, "owner"]
    assert [row["actor_id"] for row in rows[1:11]] == [None] * 10
    assert len(rows[11]["request_id"]) == 64


@pytest.fixture
def probe(stack):
    """A scratch table with a capture trigger like the ones the next migrations add."""
    name = f"audit_probe_{uuid.uuid4().hex[:12]}"
    sql(f"""
        create table public.{name} (
          id uuid primary key default gen_random_uuid(),
          workspace_id uuid not null references public.workspaces (id) on delete cascade,
          name text not null
        );
        grant select, insert, delete on public.{name} to anon, authenticated, service_role;
        create function public.{name}_capture() returns trigger
        language plpgsql security definer set search_path = '' as $$
        begin
          if tg_op = 'DELETE' then
            perform public.audit_capture(old.workspace_id, 'policy.deleted', 'policy', old.id::text, old.name);
            return old;
          end if;
          perform public.audit_capture(new.workspace_id, 'policy.created', 'policy', new.id::text, new.name);
          return new;
        end;
        $$;
        create trigger capture after insert or delete on public.{name}
          for each row execute function public.{name}_capture();
        notify pgrst, 'reload schema';
    """)
    deadline = time.monotonic() + 30
    url = f"{stack.url}/rest/v1/{name}"
    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    while httpx.get(url, headers=headers, timeout=20).status_code == 404:
        assert time.monotonic() < deadline, "PostgREST did not serve the scratch table"
        time.sleep(0.2)
    yield name
    sql(f"drop table public.{name}; drop function public.{name}_capture();")


def test_a_trigger_reads_the_actor_and_a_browser_cannot_forge_it(team, db, anon, probe):
    owner, member = team.admin, team.member

    def write(rest, name: str, headers: dict):
        response = rest.http.post(
            probe, json={"workspace_id": team.workspace, "name": name}, headers=headers
        )
        assert response.is_success, response.text

    forged = actor_header(user_id=member.id, request_id="forged")
    write(db, "server", actor_header(user_id=member.id, request_id="abc123"))
    write(owner.rest, "browser", forged)
    write(owner.rest, "browser webhook", actor_header("webhook"))
    write(anon, "anonymous", forged)
    sql(f"insert into public.{probe} (workspace_id, name) values ('{team.workspace}', 'sql');")

    seen = {row["target_label"]: row for row in entries(team.workspace)}
    who = {
        name: (row["actor_kind"], row["actor_id"], row["actor_name"], row["request_id"])
        for name, row in seen.items()
    }
    assert who == {
        "server": ("user", member.id, "Member", "abc123"),
        "browser": ("user", owner.id, "Admin", None),
        "browser webhook": ("user", owner.id, "Admin", None),
        "anonymous": ("unknown", None, "Unknown", None),
        "sql": ("unknown", None, "Unknown", None),
    }
    assert seen["server"]["category"] == "policies"


def test_rows_removed_with_their_workspace_are_not_captured_one_by_one(team, db, probe):
    response = db.insert(probe, {"workspace_id": team.workspace, "name": "Kept"})
    assert response.is_success, response.text

    assert team.admin.members("delete-workspace", team.workspace).status_code == 200
    # Hard-deleting the already soft-deleted row simulates purge cascade suppression.
    sql(f"delete from public.workspaces where id = '{uuid.UUID(team.workspace)}';")

    deleted = ["policy.created", "join_code.revoked", "workspace.deleted"]
    assert [row["action"] for row in entries(team.workspace)] == deleted
    # Only workspace.deleted / workspace.purged may be written once the workspace row is gone.
    sql(
        f"select public.audit_capture('{team.workspace}', 'workspace.deleted', 'workspace', "
        f"'{team.workspace}', 'Team');"
    )
    sql(
        f"select public.audit_capture('{team.workspace}', 'member.removed', 'member', 'm', 'Member');"
    )
    assert [row["action"] for row in entries(team.workspace)] == [*deleted, "workspace.deleted"]


def test_an_entry_that_cannot_be_written_stops_the_action(team, db, probe):
    """A covered action cannot succeed without its entry: the trigger's failure rolls it back."""
    too_long = f"audit_probe_block_{uuid.uuid4().hex[:8]}"
    sql(f"""
        create function public.{too_long}() returns trigger language plpgsql as $$
        begin raise exception 'audit insert refused'; end; $$;
        create trigger {too_long} before insert on {TABLE} for each row
          when (new.workspace_id = '{team.workspace}') execute function public.{too_long}();
    """)
    try:
        response = db.insert(probe, {"workspace_id": team.workspace, "name": "Lost"})
        assert not response.is_success
        assert db.select(probe) == []
    finally:
        sql(f"drop trigger {too_long} on {TABLE}; drop function public.{too_long}();")


def test_only_the_service_role_records_events_and_only_the_explicit_ones(team, db, anon):
    for rest in (team.admin.rest, anon):
        denied(record(rest, team.workspace, headers=actor_header(user_id=team.member.id)))
    for action in ("member.role_changed", "policy.approved", "made.up"):
        response = record(db, team.workspace, action)
        assert response.status_code == 400, f"{action}: {response.text}"
    assert record(db, str(uuid.uuid4())).status_code == 400
    for internal in ("audit_record", "audit_capture"):
        body = {
            "p_workspace_id": team.workspace,
            "p_action": "policy.approved",
            "p_target_type": "policy",
            "p_target_id": "p",
            "p_target_label": "x",
        }
        for rest in (db, team.admin.rest, anon):
            response = rest.rpc(internal, body)
            assert response.status_code in (401, 403, 404), f"{internal}: {response.text}"
    assert entries(team.workspace) == []


def test_every_definer_function_of_the_log_has_an_empty_search_path_and_no_open_grant():
    functions = json.loads(
        sql(
            "select json_agg(json_build_object("
            "'name', p.proname, 'definer', p.prosecdef, 'config', p.proconfig, "
            "'anon', has_function_privilege('anon', p.oid, 'EXECUTE'), "
            "'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'), "
            "'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'))) "
            "from pg_proc p where p.pronamespace = 'public'::regnamespace "
            r"and p.proname ~ '(^|_)audit(_|$)' and p.proname !~ '^(audit_probe|platform_|prevent_platform)';"
        )
    )
    granted = {
        function["name"]: {
            role for role in ("anon", "authenticated", "service_role") if function[role]
        }
        for function in functions
    }
    assert {name: roles for name, roles in granted.items() if roles} == {
        "record_audit_event": {"service_role"},
        "list_workspace_audit_log": {"authenticated"},
        "list_workspace_audit_people": {"authenticated"},
        "workspace_audit_log_extent": {"authenticated"},
    }
    for function in functions:
        assert 'search_path=""' in function["config"], function["name"]


def test_an_outcome_needs_its_started_entry_and_hides_it(team, db):
    owner, operation = team.admin, str(uuid.uuid4())

    def pull(outcome, operation_id=operation, action="pull_request.merged"):
        return record(
            db,
            team.workspace,
            action,
            headers=actor_header(user_id=owner.id),
            p_target_type="pull_request",
            p_target_label="acme/web#1",
            p_outcome=outcome,
            p_operation_id=operation_id,
        )

    assert pull("succeeded").status_code == 400
    assert pull("started", None).status_code == 400
    assert pull("started").status_code == 200
    assert [item["outcome"] for item in items(owner, team.workspace)] == ["started"]
    assert pull("succeeded", action="pull_request.closed").status_code == 400
    assert pull("failed").status_code == 200
    assert not pull("succeeded").is_success
    assert not pull("started").is_success
    assert [item["outcome"] for item in items(owner, team.workspace)] == ["failed"]
    assert [row["outcome"] for row in entries(team.workspace)] == ["started", "failed"]


def test_the_database_accepts_every_action_the_routes_record():
    """The route registry and the database keep separate lists; an action the database refused
    would stop the change that records it."""
    actions = ", ".join(f"'{action}'" for action in sorted(ACTIONS))
    missing = sql(
        f"select string_agg(action, ', ') from unnest(array[{actions}]) as action "
        "where public.audit_category(action) is null;"
    )
    assert missing == ""


def test_changes_hold_only_the_named_fields_that_differ():
    result = json.loads(
        sql(
            """select public.audit_changes(
                 '{"role": "reviewer", "status": "active", "secret": "a"}'::jsonb,
                 '{"role": "security_admin", "status": "active", "secret": "b"}'::jsonb,
                 array['role', 'status']);"""
        )
    )
    assert result == {"before": {"role": "reviewer"}, "after": {"role": "security_admin"}}


@pytest.mark.parametrize(
    "details",
    ["[1]", '"text"', json.dumps({"long": "x" * 9000})],
    ids=["array", "string", "over 8 KB"],
)
def test_details_are_a_small_object(team, db, details):
    response = record(db, team.workspace, p_details=json.loads(details))

    assert response.status_code == 400, response.text
    assert entries(team.workspace) == []


def test_the_name_is_the_one_the_account_has_now(team, db):
    owner = team.admin
    renamed = owner.request("PATCH", "/auth/me", json={"name": "Renamed"})
    assert renamed.status_code == 200, renamed.text

    record(db, team.workspace, headers=actor_header(user_id=owner.id))

    assert [row["actor_name"] for row in written_here(team.workspace)] == ["Renamed"]


@pytest.mark.parametrize("chosen", ["", "   "], ids=["empty", "blank"])
def test_the_start_of_an_email_is_never_stored_as_a_name(person, db, chosen):
    local = f"private.address.{uuid.uuid4().hex[:8]}"
    nameless = person(chosen, f"{local}@example.com")
    workspace = empty(nameless.new_workspace())

    record(db, workspace, headers=actor_header(user_id=nameless.id))

    [entry] = entries(workspace)
    assert entry["actor_name"] == "Unnamed member"
    assert local not in json.dumps(entry)


def test_a_name_someone_chose_is_kept_even_if_their_email_starts_with_it(person, db):
    local = f"sam{uuid.uuid4().hex[:8]}"
    sam = person(local, f"{local}@example.com")
    workspace = empty(sam.new_workspace())

    record(db, workspace, headers=actor_header(user_id=sam.id))

    assert [row["actor_name"] for row in entries(workspace)] == [local]


# --- The actor's role ----------------------------------------------------------------------


@pytest.fixture
def membership_probe(team):
    """Captures this workspace's membership changes, as the next migrations will."""
    name = f"audit_probe_{uuid.uuid4().hex[:12]}"
    sql(f"""
        create function public.{name}() returns trigger
        language plpgsql security definer set search_path = '' as $$
        declare v_row public.workspace_memberships;
        begin
          if tg_op = 'DELETE' then v_row := old; else v_row := new; end if;
          perform public.audit_capture(v_row.workspace_id, 'member.role_changed', 'member',
            v_row.id::text, v_row.role || ' ' || lower(tg_op));
          return null;
        end;
        $$;
        create trigger {name}_added after insert on public.workspace_memberships for each row
          when (new.workspace_id = '{team.workspace}') execute function public.{name}();
        create trigger {name}_changed after update of role, status, user_id on public.workspace_memberships
          for each row when (new.workspace_id = '{team.workspace}') execute function public.{name}();
        create trigger {name}_removed after delete on public.workspace_memberships for each row
          when (old.workspace_id = '{team.workspace}') execute function public.{name}();
    """)
    yield
    sql(f"""
        drop trigger {name}_added on public.workspace_memberships;
        drop trigger {name}_changed on public.workspace_memberships;
        drop trigger {name}_removed on public.workspace_memberships;
        drop function public.{name}();
    """)


def acted(workspace: str) -> list[tuple]:
    return [(row["actor_name"], row["actor_role"]) for row in written_here(workspace)]


def test_the_role_is_the_one_held_when_acting(team, db):
    owner, member = team.admin, team.member

    def as_(person):
        response = record(db, team.workspace, headers=actor_header(user_id=person.id))
        assert response.status_code == 200, response.text

    as_(owner)
    as_(member)
    set_role(team, member, "security_admin")
    as_(member)
    membership = owner.membership_in(team.workspace, member)
    owner.members("set-status", team.workspace, memberId=membership["id"], status="disabled")
    as_(member)

    assert [row["actor_role"] for row in written_here(team.workspace)] == [
        "owner",
        "reviewer",
        "security_admin",
        None,
    ]


def test_transferring_ownership_records_the_role_held_before(team, db, membership_probe):
    owner, member = team.admin, team.member
    set_role(team, member, "security_admin")
    target = owner.membership_in(team.workspace, member)
    body = {
        "p_workspace_id": team.workspace,
        "p_actor_id": owner.id,
        "p_target_member_id": target["id"],
    }
    before = len(acted(team.workspace))

    response = db.http.post(
        "rpc/transfer_workspace_ownership", json=body, headers=actor_header(user_id=owner.id)
    )
    assert response.is_success, response.text
    record(db, team.workspace, headers=actor_header(user_id=owner.id))

    # Both rows changed by the transfer, then a later action with the new role.
    assert acted(team.workspace)[before:] == [
        ("Admin", "owner"),
        ("Admin", "owner"),
        ("Admin", "security_admin"),
    ]


@pytest.mark.parametrize(
    ("profile_name", "expected"), [("Member", "Member"), (None, "Mem in Team")]
)
def test_leaving_keeps_the_role_and_name_held_before(
    team, db, membership_probe, profile_name, expected
):
    member = team.member
    sql(
        "update public.workspace_memberships set display_name = 'Mem in Team' "
        f"where workspace_id = '{team.workspace}' and user_id = '{member.id}';"
    )
    if profile_name is None:
        sql(f"update public.profiles set display_name = null where id = '{member.id}';")

    response = db.http.delete(
        "workspace_memberships",
        params={"workspace_id": f"eq.{team.workspace}", "user_id": f"eq.{member.id}"},
        headers=actor_header(user_id=member.id),
    )
    assert response.is_success, response.text

    assert acted(team.workspace) == [(expected, "reviewer")]


def test_a_membership_moved_to_the_actor_records_no_earlier_role(
    team, person, db, membership_probe
):
    joiner = person("Joiner")
    membership = team.admin.membership_in(team.workspace, team.member)

    response = db.http.patch(
        "workspace_memberships",
        params={"id": f"eq.{membership['id']}"},
        json={"user_id": joiner.id},
        headers=actor_header(user_id=joiner.id),
    )
    assert response.is_success, response.text

    assert acted(team.workspace) == [("Joiner", None)]


def test_joining_records_no_role_because_none_was_held(team, person, db, membership_probe):
    joiner = person("Joiner")
    row = {
        "workspace_id": team.workspace,
        "user_id": joiner.id,
        "email": joiner.email,
        "display_name": "Joiner",
        "role": "reviewer",
        "status": "active",
    }

    response = db.http.post(
        "workspace_memberships", json=row, headers=actor_header(user_id=joiner.id)
    )
    assert response.is_success, response.text
    record(db, team.workspace, headers=actor_header(user_id=joiner.id))

    assert acted(team.workspace) == [("Joiner", None), ("Joiner", "reviewer")]


# --- Reading -------------------------------------------------------------------------------


def test_only_active_owners_and_security_admins_read(team, person, api):
    seed(team.workspace)
    path = f"/api/v1/workspaces/{team.workspace}/audit-log"
    outsider = person("Outsider")
    outsider.new_workspace("Other")

    def table(who) -> int:
        return len(who.rest.select("workspace_audit_log", workspace_id=team.workspace))

    def refused(who) -> None:
        for suffix in ("", "/people", "/download", "/count", "/1"):
            response = read(who, team.workspace, suffix)
            assert response.status_code == 403, f"{suffix}: {response.text}"
        assert table(who) == 0
        listed = who.rest.rpc("list_workspace_audit_log", {"p_workspace_id": team.workspace})
        assert listed.json() == []
        people = who.rest.rpc("list_workspace_audit_people", {"p_workspace_id": team.workspace})
        assert people.json() == []

    assert api.get(path).status_code == 401
    assert len(items(team.admin, team.workspace)) == 1 and table(team.admin) == 1
    refused(team.member)
    refused(outsider)

    set_role(team, team.member, "security_admin")
    # The seeded entry, and the one for the role change: all of them.
    everything = len(entries(team.workspace))
    assert len(items(team.member, team.workspace)) == table(team.member) == everything == 2

    membership = team.admin.membership_in(team.workspace, team.member)
    disabled = team.admin.members(
        "set-status", team.workspace, memberId=membership["id"], status="disabled"
    )
    assert disabled.status_code == 200, disabled.text
    refused(team.member)


def test_an_entry_has_the_agreed_shape(team):
    actor = str(uuid.uuid4())
    entry = seed(
        team.workspace,
        action="member.role_changed",
        occurred_at="2026-12-26T09:14:03.123456Z",
        actor_id=actor,
        target_type="member",
        target_id="b1",
        target_label="Sam",
        details={"before": {"role": "reviewer"}, "after": {"role": "security_admin"}},
    )

    response = read(team.admin, team.workspace)

    assert response.json() == {
        "items": [
            {
                "id": entry,
                "occurred_at": "2026-12-26T09:14:03Z",
                "actor": {"kind": "user", "id": actor, "name": "Ada", "role": "reviewer"},
                "category": "members",
                "action": "member.role_changed",
                "outcome": "succeeded",
                "target": {"type": "member", "id": "b1", "label": "Sam"},
                "details": {"before": {"role": "reviewer"}, "after": {"role": "security_admin"}},
            }
        ],
        "next_cursor": None,
    }


def test_one_entry_is_read_by_its_id(team):
    seed(team.workspace, target_label="other")
    entry = seed(team.workspace, target_label="wanted")
    elsewhere = team.admin.new_workspace("Other")
    foreign = seed(elsewhere, target_label="foreign")

    response = read(team.admin, team.workspace, f"/{entry}")

    assert response.status_code == 200, response.text
    assert response.json() in items(team.admin, team.workspace)
    assert response.json()["target"]["label"] == "wanted"
    for missing in (foreign, "999999999999"):
        assert read(team.admin, team.workspace, f"/{missing}").status_code == 404
    for bad in ("abc", "0", "99999999999999999999"):
        assert read(team.admin, team.workspace, f"/{bad}").status_code == 422, bad


def test_a_link_to_a_started_entry_shows_its_outcome(team):
    operation = str(uuid.uuid4())
    values = {"action": "pull_request.merged", "operation_id": operation}
    started = seed(team.workspace, outcome="started", **values)
    assert read(team.admin, team.workspace, f"/{started}").json()["outcome"] == "started"

    finished = seed(team.workspace, outcome="succeeded", **values)

    body = read(team.admin, team.workspace, f"/{started}").json()
    assert (body["id"], body["outcome"]) == (finished, "succeeded")


def test_the_count_matches_the_filters_and_stops_past_the_download_limit(team, monkeypatch):
    for index in range(5):
        seed(team.workspace, target_label=f"policy {index}")
    seed(team.workspace, action="label.created", target_label="label")

    def count(**params):
        response = read(team.admin, team.workspace, "/count", **params)
        assert response.status_code == 200, response.text
        return response.json()

    assert count() == {"count": 6, "over_limit": False}
    assert count(category="labels") == {"count": 1, "over_limit": False}
    assert count(q="policy") == {"count": 5, "over_limit": False}

    monkeypatch.setenv("POLICYDESK_AUDIT_EXPORT_MAX_ROWS", "3")
    clear_caches()
    assert count() == {"count": 4, "over_limit": True}
    assert count(category="labels") == {"count": 1, "over_limit": False}
    assert len(entries(team.workspace)) == 6


def test_filters_narrow_the_entries(team):
    ada, bo = str(uuid.uuid4()), str(uuid.uuid4())
    seed(team.workspace, actor_id=ada, target_label="100% sure", occurred_at="2026-12-01T00:00:00Z")
    seed(
        team.workspace,
        actor_id=bo,
        action="label.created",
        target_label="under_score",
        occurred_at="2026-12-02T00:00:00Z",
    )
    seed(
        team.workspace,
        actor_id=bo,
        action="label.deleted",
        target_label="back\\slash",
        occurred_at="2026-12-03T00:00:00Z",
    )
    everything = ["back\\slash", "under_score", "100% sure"]

    def found(**params):
        return labels(team.admin, team.workspace, **params)

    assert found() == everything
    assert found(actor_id=ada) == ["100% sure"]
    assert found(category="labels") == everything[:2]
    assert found(action="label.created") == ["under_score"]
    assert found(action="label.renamed") == []
    assert found(**{"from": "2026-12-02T00:00:00Z", "to": "2026-12-03T00:00:00Z"}) == [
        "under_score"
    ]
    assert found(**{"from": "2026-12-02T07:00:00+07:00"}) == everything[:2]
    assert found(q="0% S") == ["100% sure"]
    assert found(q="r_s") == ["under_score"]
    assert found(q="k\\s") == ["back\\slash"]
    # Wildcards are text, and only the target name is searched.
    assert found(q="%%") == []
    assert found(q="__") == []
    assert found(q="Ada") == []
    assert found(actor_id=bo, category="labels", q="score") == ["under_score"]


def test_paging_returns_every_entry_once(team):
    for index in range(7):
        # Three share one instant, so the id has to break the tie.
        seed(
            team.workspace,
            target_label=str(index),
            occurred_at=f"2026-12-20T10:00:0{min(index, 2)}.000001Z",
        )
    seen, cursor = [], None
    for _ in range(10):
        params = {"limit": 3, **({"cursor": cursor} if cursor else {})}
        body = read(team.admin, team.workspace, **params).json()
        seen += [item["target"]["label"] for item in body["items"]]
        cursor = body["next_cursor"]
        if not cursor:
            break

    assert seen == ["6", "5", "4", "3", "2", "1", "0"]


@pytest.mark.parametrize(
    "params",
    [
        {"cursor": "nonsense"},
        {"cursor": "MjAyNi0xMi0yMHxhYmM="},
        {"cursor": ""},
        {"cursor": "MjAyNi0xMi0yMFQxMDowMDowMCswMDowMHw5OTk5OTk5OTk5OTk5OTk5OTk5OQ=="},
        {"limit": 0},
        {"limit": 101},
        {"q": "a"},
        {"q": "a" * 101},
        {"category": "secrets"},
        {"action": "DROP TABLE"},
        {"actor_id": "me"},
        {"from": "2026-12-20T10:00:00"},
        {"to": "yesterday"},
    ],
    ids=str,
)
def test_bad_parameters_are_422(team, params):
    response = read(team.admin, team.workspace, **params)

    assert response.status_code == 422, response.text


def test_people_are_everyone_who_acted_including_those_who_left(team):
    gone, renamed = str(uuid.uuid4()), str(uuid.uuid4())
    seed(team.workspace, actor_id=gone, actor_name="zed")
    seed(team.workspace, actor_id=renamed, actor_name="Old", occurred_at="2026-12-01T00:00:00Z")
    seed(team.workspace, actor_id=renamed, actor_name="Bea", occurred_at="2026-12-02T00:00:00Z")
    seed(team.workspace, actor_kind="webhook", actor_name="GitHub")
    other = team.admin.new_workspace("Other")
    seed(other, actor_id=str(uuid.uuid4()), actor_name="Elsewhere")

    response = read(team.admin, team.workspace, "/people")

    assert response.json() == {
        "items": [{"id": renamed, "name": "Bea"}, {"id": gone, "name": "zed"}]
    }


# --- Download ------------------------------------------------------------------------------


def download(person, workspace: str, **params):
    response = read(person, workspace, "/download", **params)
    rows = list(csv.reader(io.StringIO(response.text))) if response.status_code == 200 else []
    return response, rows


def test_the_download_is_a_formula_safe_csv_that_records_itself(team):
    owner = team.admin
    actor = str(uuid.uuid4())
    first = seed(
        team.workspace,
        actor_id=actor,
        target_id="-target",
        actor_name="=cmd()",
        actor_role=None,
        target_label="+1",
        details={"before": {"colour": "=red"}, "after": {"colour": "blue"}},
    )
    second = seed(
        team.workspace,
        action="label.merged",
        target_label="-2",
        details={"after": {"name": "kept"}, "policies": 3},
    )
    third = seed(team.workspace, actor_name="@me", details={"version": 2})

    response, rows = download(owner, team.workspace)

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["cache-control"] == "no-store"
    assert re.fullmatch(
        r'attachment; filename="zentra-audit-log-\d{4}-\d\d-\d\d\.csv"',
        response.headers["content-disposition"],
    )
    assert rows[0] == [
        "UTC time",
        "person",
        "person ID",
        "role",
        "kind",
        "action",
        "outcome",
        "target",
        "target ID",
        "before",
        "after",
        "details",
        "entry ID",
    ]
    by_id = {
        row["entry ID"]: row for row in (dict(zip(rows[0], line, strict=True)) for line in rows[1:])
    }
    assert list(by_id) == [third, second, first]
    assert {
        key: value for key, value in by_id[first].items() if key not in ("before", "after")
    } == {
        "UTC time": "2026-12-20T10:00:00Z",
        "person": "'=cmd()",
        "person ID": actor,
        "role": "",
        "kind": "user",
        "action": "policy.created",
        "outcome": "succeeded",
        "target": "'+1",
        "target ID": "'-target",
        "details": "",
        "entry ID": first,
    }
    assert json.loads(by_id[first]["before"]) == {"colour": "=red"}
    assert json.loads(by_id[first]["after"]) == {"colour": "blue"}
    # "after" only ever means a changed value; everything else has its own column.
    assert (by_id[second]["role"], by_id[second]["before"]) == ("reviewer", "")
    assert json.loads(by_id[second]["after"]) == {"name": "kept"}
    assert json.loads(by_id[second]["details"]) == {"policies": 3}
    assert [by_id[third][key] for key in ("person", "person ID", "before", "after")] == [
        "'@me",
        "",
        "",
        "",
    ]
    assert json.loads(by_id[third]["details"]) == {"version": 2}

    exported = entries(team.workspace)[-1]
    assert (exported["action"], exported["category"]) == ("audit.exported", "audit")
    assert (exported["actor_kind"], exported["actor_id"]) == ("user", owner.id)
    assert exported["actor_role"] == "owner"
    assert exported["request_id"] == response.headers["x-request-id"]
    assert exported["details"] == {"filters": {}, "rows": 3}
    assert exported["target_label"] == "Team"


def test_the_download_says_how_long_it_is(team):
    """So that a file cut off on the way can be told from a whole one."""
    seed(team.workspace)
    response = team.admin.api.get(
        f"/api/v1/workspaces/{team.workspace}/audit-log/download",
        headers={"Authorization": f"Bearer {team.admin.token}", "Accept-Encoding": "identity"},
    )

    assert response.status_code == 200, response.text
    assert int(response.headers["content-length"]) == len(response.content)


def test_the_actor_header_of_a_download_stays_on_its_own_request(team):
    from policydesk_api.core.supabase import get_admin_client

    assert download(team.admin, team.workspace)[0].status_code == 200
    get_admin_client().rpc(
        "record_audit_event",
        {
            "p_workspace_id": team.workspace,
            "p_action": "join_code.revealed",
            "p_target_type": "join_code",
        },
    ).execute()

    assert [(row["action"], row["actor_kind"]) for row in entries(team.workspace)] == [
        ("audit.exported", "user"),
        ("join_code.revealed", "unknown"),
    ]


def test_the_download_takes_the_filters_and_keeps_the_search_words_out_of_the_log(team):
    seed(team.workspace, target_label="alpha")
    seed(team.workspace, action="label.created", target_label="beta")

    response, rows = download(team.admin, team.workspace, q="alp", category="policies")

    assert response.status_code == 200, response.text
    assert [row[7] for row in rows[1:]] == ["alpha"]
    assert entries(team.workspace)[-1]["details"] == {
        "filters": {"category": "policies", "name_search": True},
        "rows": 1,
    }


def test_the_download_reads_every_page(team, monkeypatch):
    from policydesk_api.services import audit_log

    monkeypatch.setattr(audit_log, "EXPORT_PAGE_SIZE", 2)
    for index in range(5):
        seed(team.workspace, target_label=str(index))

    _, rows = download(team.admin, team.workspace)

    assert [row[7] for row in rows[1:]] == ["4", "3", "2", "1", "0"]


def test_a_server_that_returns_short_pages_still_sends_every_row(team, monkeypatch):
    from policydesk_api.repositories import audit_log as repository
    from policydesk_api.services import audit_log

    real = repository.list_entries
    monkeypatch.setattr(audit_log, "EXPORT_PAGE_SIZE", 3)
    monkeypatch.setattr(repository, "list_entries", lambda client, params: real(client, params)[:1])
    for index in range(4):
        seed(team.workspace, target_label=str(index))

    _, rows = download(team.admin, team.workspace)

    assert [row[7] for row in rows[1:]] == ["3", "2", "1", "0"]


def test_a_download_that_is_cut_short_fails_instead_of_looking_complete(team, monkeypatch):
    from policydesk_api.repositories import audit_log as repository
    from policydesk_api.services import audit_log

    real = repository.list_entries

    def only_the_first_page(client, params):
        # What a reader demoted part way sees: nothing more.
        return [] if "p_after_id" in params else real(client, params)

    monkeypatch.setattr(audit_log, "EXPORT_PAGE_SIZE", 2)
    monkeypatch.setattr(repository, "list_entries", only_the_first_page)
    for index in range(5):
        seed(team.workspace, target_label=str(index))

    response, _ = download(team.admin, team.workspace)

    # Refused as a whole: the middleware would close a half-sent file as if it were complete.
    assert response.status_code == 409, response.text
    assert "cut short" in response.json()["detail"]
    assert "content-disposition" not in response.headers


def test_counting_is_rate_limited(team, monkeypatch):
    monkeypatch.setenv("POLICYDESK_AUDIT_COUNT_LIMIT", "2")
    clear_caches()

    statuses = [read(team.admin, team.workspace, "/count") for _ in range(3)]

    assert [response.status_code for response in statuses] == [200, 200, 429]
    assert int(statuses[-1].headers["retry-after"]) > 0


def test_a_download_over_the_row_limit_or_the_rate_limit_is_refused(team, monkeypatch):
    seed(team.workspace)
    seed(team.workspace)
    monkeypatch.setenv("POLICYDESK_AUDIT_EXPORT_MAX_ROWS", "1")
    clear_caches()
    response, _ = download(team.admin, team.workspace)
    assert response.status_code == 413, response.text
    assert len(entries(team.workspace)) == 2

    monkeypatch.setenv("POLICYDESK_AUDIT_EXPORT_MAX_ROWS", "2")
    monkeypatch.setenv("POLICYDESK_AUDIT_EXPORT_LIMIT", "1")
    clear_caches()
    assert download(team.admin, team.workspace)[0].status_code == 200
    response, _ = download(team.admin, team.workspace)
    assert response.status_code == 429, response.text
    assert int(response.headers["retry-after"]) > 0
    assert [row["action"] for row in entries(team.workspace)].count("audit.exported") == 1


def test_nothing_is_downloaded_when_the_entry_cannot_be_written(team):
    seed(team.workspace, target_label="private name")
    block = f"audit_probe_block_{uuid.uuid4().hex[:8]}"
    sql(f"""
        create function public.{block}() returns trigger language plpgsql as $$
        begin raise exception 'audit insert refused'; end; $$;
        create trigger {block} before insert on {TABLE} for each row
          when (new.workspace_id = '{team.workspace}') execute function public.{block}();
    """)
    try:
        response = team.admin.get(f"/workspaces/{team.workspace}/audit-log/download")
    except Exception as error:  # the test client re-raises what becomes a 500
        assert "private name" not in str(error)
    else:
        assert response.status_code >= 500, response.text
        assert "private name" not in response.text
    finally:
        sql(f"drop trigger {block} on {TABLE}; drop function public.{block}();")
