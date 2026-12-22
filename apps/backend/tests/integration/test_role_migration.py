"""The role migration, proven on a seeded old-roles database.

The main stack in VERIFY_SUPABASE_WORKDIR already has every migration applied
to an empty database, which proves the empty case. This test builds a second
throwaway project at the PRE-migration state, seeds workspaces with old
'admin' and 'member' rows, applies only the role migration, and asserts the
exact mapping. The developer's "policies-client" project is never touched.
"""

import os
import re
import shutil
import subprocess
import uuid
from pathlib import Path

import httpx
import pytest

BACKEND = Path(__file__).parents[2]
MIGRATIONS = BACKEND / "supabase" / "migrations"
ROLE_MIGRATION = "20261214120000_three_role_permission_model.sql"
PASSWORD = "migration-test-password"
# Each xdist worker builds its own project, on its own port block.
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_ROLE_MIGRATION_PORT_BASE", "15620")) + 16 * WORKER


def cli() -> str:
    found = shutil.which("supabase") or str(BACKEND / "node_modules" / ".bin" / "supabase")
    return found


def run_cli(workdir: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([cli(), "--workdir", workdir, *args], capture_output=True, text=True)


@pytest.fixture(scope="module")
def migrated():
    """A throwaway project: old-roles schema, seeded rows, then the role migration.

    Yields (service-key REST helper, expected mapping to assert). Built once
    per pytest-xdist worker on its own port block; the tests only read (their
    direct write attempts are refused by the new rules).
    """
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")

    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent / f"pd-role-migration-{os.getpid()}"
    )
    project = workdir.name
    (workdir / "supabase" / "migrations").mkdir(parents=True)
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        if migration.name != ROLE_MIGRATION:
            shutil.copy(migration, workdir / "supabase" / "migrations" / migration.name)
    (workdir / "supabase" / "config.toml").write_text(
        "\n".join(
            [
                f'project_id = "{project}"',
                "[api]",
                f"port = {PORT_BASE + 1}",
                "[db]",
                f"port = {PORT_BASE + 2}",
                f"shadow_port = {PORT_BASE}",
                "[studio]",
                f"port = {PORT_BASE + 3}",
                "[local_smtp]",
                f"port = {PORT_BASE + 4}",
                "",
            ]
        )
    )

    started = run_cli(
        workdir,
        "start",
        "-x",
        "realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
    )
    assert started.returncode == 0, started.stderr
    try:
        status = run_cli(workdir, "status", "-o", "env")
        values = dict(re.findall(r'^([A-Z_]+)="?(.*?)"?$', status.stdout, re.M))
        assert "API_URL" in values, status.stdout + status.stderr
        url, service = values["API_URL"], values["SERVICE_ROLE_KEY"]

        users = _sign_up_users(url, service)
        rest = _Rest(url, service, service)
        _seed_old_roles(rest, users)

        applied = subprocess.run(
            ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres", "-f", "-"],
            input=(MIGRATIONS / ROLE_MIGRATION).read_text(),
            capture_output=True,
            text=True,
        )
        assert applied.returncode == 0, applied.stdout + applied.stderr

        yield rest, users
    finally:
        run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)


def _sign_up_users(url: str, service: str) -> dict[str, str]:
    headers = {"apikey": service, "Authorization": f"Bearer {service}"}
    users = {}
    for name in ("u1", "u2", "u3", "u4", "u5"):
        email = f"{name}-{uuid.uuid4().hex[:8]}@example.com"
        created = httpx.post(
            f"{url}/auth/v1/admin/users",
            headers=headers,
            timeout=20,
            json={"email": email, "password": PASSWORD, "email_confirm": True},
        )
        assert created.is_success, created.text
        users[name] = created.json()["id"]
    return users


class _Rest:
    def __init__(self, url: str, api_key: str, token: str) -> None:
        self.http = httpx.Client(
            base_url=f"{url}/rest/v1/",
            headers={"apikey": api_key, "Authorization": f"Bearer {token}"},
            timeout=20,
        )

    def insert(self, table: str, values: dict) -> httpx.Response:
        return self.http.post(table, json=values, headers={"Prefer": "return=representation"})

    def select(self, table: str, **filters) -> list[dict]:
        params = {"select": "*", **{key: f"eq.{value}" for key, value in filters.items()}}
        response = self.http.get(table, params=params)
        assert response.is_success, f"select {table}: {response.status_code} {response.text}"
        return response.json()

    def update(self, table: str, values: dict, **filters) -> httpx.Response:
        params = {key: f"eq.{value}" for key, value in filters.items()}
        return self.http.patch(table, params=params, json=values)

    def close(self):
        self.http.close()


def _seed_old_roles(rest: _Rest, users: dict[str, str]) -> dict[str, str]:
    """Three workspaces exercising every branch of the owner assignment."""
    workspaces = {}
    for name in ("creator-led", "no-creator", "creator-without-membership"):
        inserted = rest.insert("workspaces", {"name": name})
        assert inserted.is_success, inserted.text
        workspaces[name] = inserted.json()[0]["id"]

    def member(workspace, user, role, status="active", minutes=0):
        row = {
            "workspace_id": workspace,
            "user_id": user,
            "email": f"{user}@example.com" if user else None,
            "display_name": "Seeded",
            "role": role,
            "status": status,
            "is_default": False,
            "created_at": f"2026-01-01T00:{minutes:02d}:00+00:00",
        }
        inserted = rest.insert("workspace_memberships", row)
        assert inserted.is_success, inserted.text

    # A: the creator is a member, so they become the owner.
    rest.http.patch(
        "workspaces",
        params={"id": f"eq.{workspaces['creator-led']}"},
        json={"created_by": users["u1"]},
    )
    member(workspaces["creator-led"], users["u1"], "admin", minutes=1)
    member(workspaces["creator-led"], users["u2"], "admin", minutes=2)
    member(workspaces["creator-led"], users["u3"], "member", minutes=3)

    # B: no creator recorded; the earliest-created active admin becomes the owner.
    member(workspaces["no-creator"], users["u2"], "admin", minutes=1)
    member(workspaces["no-creator"], users["u4"], "admin", minutes=2)

    # C: the creator has no membership here, so its earliest active admin owns it.
    rest.http.patch(
        "workspaces",
        params={"id": f"eq.{workspaces['creator-without-membership']}"},
        json={"created_by": users["u5"]},
    )
    member(workspaces["creator-without-membership"], users["u4"], "admin", minutes=1)
    member(workspaces["creator-without-membership"], users["u1"], "member", minutes=2)

    return workspaces


def test_old_roles_are_renamed_and_each_workspace_gets_one_owner(migrated):
    rest, users = migrated

    roles = {
        (row["workspace_id"], row["user_id"]): (row["role"], row["status"])
        for row in rest.select("workspace_memberships")
    }

    # Every old 'admin' became a security admin and every 'member' a reviewer,
    # except where the owner assignment picked the row.
    assert sorted(role for (role, _status) in roles.values()) == sorted(
        ["owner"] * 3 + ["security_admin"] * 2 + ["reviewer"] * 2
    )
    workspaces = {row["name"]: row["id"] for row in rest.select("workspaces")}
    # A: the creator became the owner.
    assert roles[(workspaces["creator-led"], users["u1"])] == ("owner", "active")
    assert roles[(workspaces["creator-led"], users["u2"])] == ("security_admin", "active")
    assert roles[(workspaces["creator-led"], users["u3"])] == ("reviewer", "active")
    # B: no creator, so the earliest-created active admin owns it.
    assert roles[(workspaces["no-creator"], users["u2"])] == ("owner", "active")
    assert roles[(workspaces["no-creator"], users["u4"])] == ("security_admin", "active")
    # C: the creator has no membership, so the workspace's own earliest admin owns it.
    assert roles[(workspaces["creator-without-membership"], users["u4"])] == ("owner", "active")
    assert roles[(workspaces["creator-without-membership"], users["u1"])] == ("reviewer", "active")

    # Exactly one active owner per workspace.
    for workspace in workspaces.values():
        owners = [
            row
            for row in rest.select("workspace_memberships", workspace_id=workspace)
            if row["role"] == "owner" and row["status"] == "active"
        ]
        assert len(owners) == 1


def test_the_new_constraint_rejects_the_old_role_names(migrated):
    rest, users = migrated

    refused = rest.insert(
        "workspace_memberships",
        {
            "workspace_id": rest.select("workspaces")[0]["id"],
            "user_id": users["u5"],
            "role": "admin",
        },
    )

    assert refused.status_code == 400
    assert "workspace_memberships_role_check" in refused.text


def test_the_owner_rows_are_protected_after_the_migration(migrated):
    rest, users = migrated
    workspaces = {row["name"]: row["id"] for row in rest.select("workspaces")}
    creator_led = workspaces["creator-led"]

    demoted = rest.update(
        "workspace_memberships",
        {"role": "security_admin"},
        workspace_id=creator_led,
        user_id=users["u1"],
    )

    assert demoted.status_code == 400
    assert "Transfer ownership first" in demoted.text
    row = rest.select("workspace_memberships", workspace_id=creator_led, user_id=users["u1"])[0]
    assert row["role"] == "owner"

    # A second owner cannot be written directly either: the partial unique
    # index refuses it (PostgREST reports unique violations as conflicts).
    second = rest.update(
        "workspace_memberships",
        {"role": "owner"},
        workspace_id=creator_led,
        user_id=users["u2"],
    )
    assert second.status_code == 409
    assert "workspace_memberships_one_owner_per_workspace_idx" in second.text


def test_a_fresh_database_also_applies_the_migration(stack):
    """The main stack started empty and applied every migration, mine included:
    its rows already use the new role names."""
    from tests.integration.conftest import read_stack  # noqa: PLC0415

    assert os.environ.get("VERIFY_SUPABASE_WORKDIR")
    migrated_stack = read_stack(os.environ["VERIFY_SUPABASE_WORKDIR"])
    rest = _Rest(migrated_stack.url, migrated_stack.service_key, migrated_stack.service_key)
    try:
        roles = {row["role"] for row in rest.select("workspace_memberships")}
        assert roles <= {"owner", "security_admin", "reviewer"}
    finally:
        rest.close()
