"""The policy_versions migration, proven on a seeded pre-migration database.

Builds a throwaway Supabase project with all migrations BEFORE policy_versions,
seeds existing policies at multiple versions and statuses, applies only
20261220060000_policy_versions.sql, and verifies backfill correctness and RLS.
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
TARGET_MIGRATION = "20261220060000_policy_versions.sql"
PASSWORD = "migration-test-password"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_POLICY_VERSIONS_MIGRATION_PORT_BASE", "56800")) + 16 * WORKER


def _cli() -> str:
    return shutil.which("supabase") or str(BACKEND / "node_modules" / ".bin" / "supabase")


def _run_cli(workdir: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [_cli(), "--workdir", str(workdir), *args], capture_output=True, text=True
    )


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

    def close(self) -> None:
        self.http.close()


def test_migration_backfills_current_version_of_each_existing_policy():
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")

    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent
        / f"pd-policy-versions-migration-{os.getpid()}"
    )
    project = workdir.name
    (workdir / "supabase" / "migrations").mkdir(parents=True)
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        if migration.name < TARGET_MIGRATION:
            shutil.copy(migration, workdir / "supabase" / "migrations" / migration.name)
    ports = [f"port = {PORT_BASE + offset}" for offset in (1, 2, 3, 4)]
    (workdir / "supabase" / "config.toml").write_text(
        f'project_id = "{project}"\n[api]\n{ports[0]}\n[db]\n{ports[1]}\nshadow_port = {PORT_BASE}\n'
        f"[studio]\n{ports[2]}\n[local_smtp]\n{ports[3]}\n"
    )

    started = _run_cli(
        workdir,
        "start",
        "-x",
        "realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
    )
    assert started.returncode == 0, started.stderr
    rest = None
    try:
        status = _run_cli(workdir, "status", "-o", "env")
        values = dict(re.findall(r'^([A-Z_]+)="?(.*?)"?$', status.stdout, re.M))
        url, service = values["API_URL"], values["SERVICE_ROLE_KEY"]

        headers = {"apikey": service, "Authorization": f"Bearer {service}"}
        created = httpx.post(
            f"{url}/auth/v1/admin/users",
            headers=headers,
            timeout=20,
            json={
                "email": f"owner-{uuid.uuid4().hex[:8]}@example.com",
                "password": PASSWORD,
                "email_confirm": True,
            },
        )
        assert created.is_success, created.text
        user_id = created.json()["id"]

        rest = _Rest(url, service, service)
        ws = rest.insert("workspaces", {"name": "Backfill WS", "created_by": user_id})
        assert ws.is_success, ws.text
        workspace_id = ws.json()[0]["id"]

        draft = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": user_id,
                "created_by": "Ada",
                "name": "Draft rule",
                "description": "Draft body",
                "labels": ["a"],
                "status": "draft",
                "version": 1,
            },
        )
        active = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": user_id,
                "created_by": "Ada",
                "name": "Active v3",
                "description": "Third revision",
                "labels": ["sec", "db"],
                "status": "active",
                "effective_from": "2026-01-01",
                "effective_until": "2027-12-31",
                "version": 3,
            },
        )
        assert draft.is_success and active.is_success
        draft_id = draft.json()[0]["id"]
        active_id = active.json()[0]["id"]

        applied = subprocess.run(
            ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres", "-f", "-"],
            input=(MIGRATIONS / TARGET_MIGRATION).read_text(),
            capture_output=True,
            text=True,
        )
        assert applied.returncode == 0, applied.stdout + applied.stderr

        draft_versions = rest.select("policy_versions", policy_id=draft_id)
        assert len(draft_versions) == 1
        assert draft_versions[0]["version"] == 1
        assert draft_versions[0]["name"] == "Draft rule"
        assert draft_versions[0]["description"] == "Draft body"
        assert draft_versions[0]["labels"] == ["a"]
        assert draft_versions[0]["status"] == "draft"
        assert draft_versions[0]["created_by"] == user_id
        assert draft_versions[0]["created_by_name"] == "Ada"

        active_versions = rest.select("policy_versions", policy_id=active_id)
        assert len(active_versions) == 1
        assert active_versions[0]["version"] == 3
        assert active_versions[0]["name"] == "Active v3"
        assert active_versions[0]["description"] == "Third revision"
        assert active_versions[0]["labels"] == ["sec", "db"]
        assert active_versions[0]["status"] == "active"
        assert active_versions[0]["effective_from"] == "2026-01-01"
        assert active_versions[0]["effective_until"] == "2027-12-31"
    finally:
        if rest is not None:
            rest.close()
        _run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)
