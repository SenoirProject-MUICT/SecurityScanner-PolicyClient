"""The policy severity migration, proven on a database that already holds policies.

Builds a throwaway Supabase project with all migrations BEFORE policy severity, seeds policies
and their version snapshots, then applies only 20261222010000_policy_severity.sql, twice.
"""

import os
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path

import httpx
import pytest

from tests.integration.test_policy_versions_migration import _Rest, _run_cli

MIGRATIONS = Path(__file__).parents[2] / "supabase" / "migrations"
TARGET_MIGRATION = "20261222010000_policy_severity.sql"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_SEVERITY_MIGRATION_PORT_BASE", "16020")) + 16 * WORKER


def test_existing_policies_and_versions_become_medium_and_the_file_can_run_again():
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")

    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent
        / f"pd-policy-severity-migration-{os.getpid()}"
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
        created = httpx.post(
            f"{url}/auth/v1/admin/users",
            headers={"apikey": service, "Authorization": f"Bearer {service}"},
            timeout=20,
            json={
                "email": f"ada-{uuid.uuid4().hex[:8]}@example.com",
                "password": "migration-test-password",
                "email_confirm": True,
            },
        )
        assert created.is_success, created.text
        user_id = created.json()["id"]

        rest = _Rest(url, service, service)
        workspace = rest.insert("workspaces", {"name": "Severity WS", "created_by": user_id})
        assert workspace.is_success, workspace.text
        policy = rest.insert(
            "policies",
            {
                "workspace_id": workspace.json()[0]["id"],
                "owner_id": user_id,
                "created_by": "Ada",
                "name": "Old rule",
                "description": "Written before severity",
                "status": "active",
                "version": 2,
                "updated_at": "2026-06-15T15:00:00+00:00",
            },
        )
        assert policy.is_success, policy.text
        before = policy.json()[0]

        sql = (MIGRATIONS / TARGET_MIGRATION).read_text()
        for _ in range(2):
            applied = subprocess.run(
                ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres"]
                + ["-v", "ON_ERROR_STOP=1", "--single-transaction"],
                input=sql + "\nnotify pgrst, 'reload schema';\n",
                capture_output=True,
                text=True,
            )
            assert applied.returncode == 0, applied.stderr

        # The REST gateway reloads its schema shortly after the notification.
        for _ in range(100):
            if rest.http.get("policies", params={"select": "severity"}).is_success:
                break
            time.sleep(0.2)

        after = rest.select("policies", id=before["id"])[0]
        assert after["severity"] == "medium"
        assert (after["version"], after["updated_at"]) == (2, before["updated_at"])
        versions = rest.select("policy_versions", policy_id=before["id"])
        assert [(v["version"], v["severity"]) for v in versions] == [(2, "medium")]
    finally:
        if rest is not None:
            rest.close()
        _run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)
