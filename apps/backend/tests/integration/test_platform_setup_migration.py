"""The platform-setup migration on an EXISTING install, proven on a seeded throwaway database.

A second throwaway project is built with all migrations earlier than this one, seeded with users,
workspaces, memberships and a policy, and then gets only the new migration. It must not guess an
owner, must leave every existing row as it was, and an existing account must be able to claim with
the setup code. The developer's "policies-client" project is never touched.
"""

import os
import re
import shutil
import subprocess
import uuid
from pathlib import Path

import httpx
import pytest

from policydesk_api.services.platform_setup import hash_code
from tests.support.postgrest import wait_for_rpc

BACKEND = Path(__file__).parents[2]
MIGRATIONS = BACKEND / "supabase" / "migrations"
SETUP_MIGRATION = "20261216000000_platform_setup_and_owner.sql"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_SETUP_MIGRATION_PORT_BASE", "15820")) + 16 * WORKER
SEEDED_TABLES = ("workspaces", "workspace_memberships", "policies", "profiles")


def run_cli(workdir: Path, *args: str) -> subprocess.CompletedProcess:
    cli = shutil.which("supabase") or str(BACKEND / "node_modules" / ".bin" / "supabase")
    return subprocess.run([cli, "--workdir", str(workdir), *args], capture_output=True, text=True)


class Rest:
    def __init__(self, url: str, key: str) -> None:
        self.url, self.headers = url, {"apikey": key, "Authorization": f"Bearer {key}"}
        self.http = httpx.Client(base_url=f"{url}/rest/v1/", headers=self.headers, timeout=20)

    def insert(self, table: str, values: dict) -> dict:
        response = self.http.post(table, json=values, headers={"Prefer": "return=representation"})
        assert response.is_success, f"{table}: {response.text}"
        return response.json()[0]

    def all(self, table: str) -> list[dict]:
        response = self.http.get(table, params={"select": "*"})
        assert response.is_success, f"{table}: {response.text}"
        return sorted(response.json(), key=lambda row: str(row.get("id") or row))


@pytest.fixture(scope="module")
def existing_install():
    """Yields (service REST, seeded user ids, the seeded tables before the migration, psql output)."""
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")
    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent / f"pd-setup-migration-{os.getpid()}"
    )
    project = workdir.name
    assert project != "policies-client"
    (workdir / "supabase" / "migrations").mkdir(parents=True)
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        if migration.name < SETUP_MIGRATION:
            shutil.copy(migration, workdir / "supabase" / "migrations" / migration.name)
    ports = [f"port = {PORT_BASE + offset}" for offset in (1, 2, 3, 4)]
    (workdir / "supabase" / "config.toml").write_text(
        f'project_id = "{project}"\n[api]\n{ports[0]}\n[db]\n{ports[1]}\nshadow_port = {PORT_BASE}\n'
        f"[studio]\n{ports[2]}\n[local_smtp]\n{ports[3]}\n"
    )
    started = run_cli(
        workdir,
        "start",
        "-x",
        "realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
    )
    assert started.returncode == 0, started.stderr[-2000:]
    try:
        status = run_cli(workdir, "status", "-o", "env")
        values = dict(re.findall(r'^([A-Z_]+)="?(.*?)"?$', status.stdout, re.M))
        rest = Rest(values["API_URL"], values["SERVICE_ROLE_KEY"])
        users = _seed(rest)
        before = {table: rest.all(table) for table in SEEDED_TABLES}
        applied = subprocess.run(
            [
                "docker",
                "exec",
                "-i",
                f"supabase_db_{project}",
                "psql",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "postgres",
                "-f",
                "-",
            ],
            input=(MIGRATIONS / SETUP_MIGRATION).read_text(),
            capture_output=True,
            text=True,
        )
        assert applied.returncode == 0, applied.stdout + applied.stderr
        _wait_for_schema_reload(project, rest)
        yield rest, users, before
        rest.http.close()
    finally:
        run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)


def _wait_for_schema_reload(project: str, rest: Rest) -> None:
    """DDL applied over psql reaches PostgREST's schema cache asynchronously; ask, then wait for the RPC."""
    reload_requested = subprocess.run(
        [
            "docker",
            "exec",
            f"supabase_db_{project}",
            "psql",
            "-U",
            "postgres",
            "-c",
            "notify pgrst, 'reload schema'",
        ],
        capture_output=True,
        text=True,
    )
    assert reload_requested.returncode == 0, (
        f"Could not request PostgREST schema reload: {reload_requested.stdout}{reload_requested.stderr}"
    )
    # A random user and code hash match no setup code, so the claim returns without changing anything.
    wait_for_rpc(
        rest.http,
        "claim_platform_owner",
        {"p_user_id": str(uuid.uuid4()), "p_code_hash": uuid.uuid4().hex},
    )


def _seed(rest: Rest) -> list[str]:
    users = []
    for name in ("owner-a", "owner-b", "reviewer"):
        created = httpx.post(
            f"{rest.url}/auth/v1/admin/users",
            headers=rest.headers,
            timeout=20,
            json={
                "email": f"{name}-{uuid.uuid4().hex[:8]}@example.com",
                "password": "seeded-password",
                "email_confirm": True,
            },
        )
        assert created.is_success, created.text
        users.append(created.json()["id"])
    for index, owner in enumerate(users[:2]):
        workspace = rest.insert("workspaces", {"name": f"Existing {index}", "created_by": owner})[
            "id"
        ]
        rest.insert(
            "workspace_memberships",
            {
                "workspace_id": workspace,
                "user_id": owner,
                "email": f"{owner}@example.com",
                "display_name": "Owner",
                "role": "owner",
                "status": "active",
                "is_default": True,
            },
        )
        rest.insert(
            "workspace_memberships",
            {
                "workspace_id": workspace,
                "user_id": users[2],
                "email": f"{users[2]}@example.com",
                "display_name": "Reviewer",
                "role": "reviewer",
                "status": "active",
                "is_default": index == 0,
            },
        )
        rest.insert(
            "policies", {"name": f"Policy {index}", "workspace_id": workspace, "owner_id": owner}
        )
    return users


def test_an_existing_install_starts_in_setup_needed_without_a_guessed_owner(existing_install):
    rest, _users, _before = existing_install
    [row] = rest.all("platform_setup")
    assert row["owner_id"] is None
    assert row["claimed_at"] is None
    assert row["setup_code_hash"] is None


def test_existing_users_workspaces_and_data_are_untouched(existing_install):
    rest, _users, before = existing_install
    assert len(before["workspaces"]) == 2 and len(before["workspace_memberships"]) == 4
    for table in SEEDED_TABLES:
        assert rest.all(table) == before[table], table


def test_an_existing_account_can_claim_with_the_setup_code(existing_install):
    rest, users, before = existing_install
    code_hash = hash_code("ABCD-EFGH-JKMN-PQRS")
    updated = rest.http.patch(
        "platform_setup",
        params={"singleton": "eq.true"},
        json={"setup_code_hash": code_hash, "setup_code_expires_at": "2999-01-01T00:00:00+00:00"},
    )
    assert updated.is_success, updated.text
    claimed = rest.http.post(
        "rpc/claim_platform_owner", json={"p_user_id": users[2], "p_code_hash": code_hash}
    )
    assert claimed.json() == "claimed", claimed.text
    assert rest.all("platform_setup")[0]["owner_id"] == users[2]
    for table in SEEDED_TABLES:
        assert rest.all(table) == before[table], table
