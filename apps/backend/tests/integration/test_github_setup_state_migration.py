"""The GitHub App setup-state migration on an EXISTING install, proven on a seeded throwaway database.

A separate throwaway project is built with every migration except this one, holds a workspace-origin
setup state, and then gets only this migration. The row must stay valid, and the new rules must hold.
The developer's "policies-client" project is never touched.
"""

import os
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path

import pytest

from tests.integration.test_platform_setup_migration import MIGRATIONS, Rest, run_cli

NEW_MIGRATION = "20261217000000_setup_github_app_state.sql"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_SETUP_STATE_MIGRATION_PORT_BASE", "56640")) + 16 * WORKER
TABLE = "github_app_setup_states"
EXPIRES = "2099-01-01T00:00:00+00:00"


def psql(project: str, sql: str) -> subprocess.CompletedProcess:
    return subprocess.run(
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
        input=sql,
        capture_output=True,
        text=True,
    )


@pytest.fixture(scope="module")
def existing_install():
    """Yields (service REST, project id, the workspace-origin row inserted before the migration)."""
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")
    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent
        / f"pd-setup-state-migration-{os.getpid()}"
    )
    project = workdir.name
    assert project != "policies-client"
    (workdir / "supabase" / "migrations").mkdir(parents=True)
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        if migration.name != NEW_MIGRATION:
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
        seeded = {
            "nonce": f"old-{uuid.uuid4().hex}",
            "user_id": str(uuid.uuid4()),
            "workspace_id": str(uuid.uuid4()),
            "expires_at": EXPIRES,
        }
        assert (
            psql(
                project,
                f"insert into public.{TABLE} (nonce, user_id, workspace_id, expires_at) "
                f"values ('{seeded['nonce']}', '{seeded['user_id']}', '{seeded['workspace_id']}', '{EXPIRES}');",
            ).returncode
            == 0
        )
        applied = psql(project, (MIGRATIONS / NEW_MIGRATION).read_text())
        assert applied.returncode == 0, applied.stdout + applied.stderr
        reload_requested = psql(project, "notify pgrst, 'reload schema';")
        assert reload_requested.returncode == 0, (
            "Could not request PostgREST schema reload for github_app_setup_states: "
            f"{reload_requested.stdout}{reload_requested.stderr}"
        )
        probe_nonce = f"schema-reload-{uuid.uuid4().hex}"
        for _ in range(150):
            schema_check = rest.http.post(
                TABLE,
                json={
                    "nonce": probe_nonce,
                    "user_id": str(uuid.uuid4()),
                    "origin": "setup",
                    "expires_at": EXPIRES,
                },
            )
            if schema_check.is_success:
                break
            if schema_check.json().get("code") != "PGRST204":
                pytest.fail(
                    "Could not verify github_app_setup_states.origin after the schema reload: "
                    f"{schema_check.status_code}: {schema_check.text}"
                )
            time.sleep(0.2)
        else:
            pytest.fail(
                "PostgREST did not expose github_app_setup_states.origin for inserts after the "
                f"schema reload within 30 seconds; last response was {schema_check.status_code}: "
                f"{schema_check.text}"
            )
        removed_probe = rest.http.delete(TABLE, params={"nonce": f"eq.{probe_nonce}"})
        assert removed_probe.is_success, (
            "Could not remove the temporary PostgREST schema reload probe: "
            f"{removed_probe.status_code}: {removed_probe.text}"
        )
        yield rest, project, seeded
        rest.http.close()
    finally:
        run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)


def test_an_existing_state_stays_valid_and_is_a_workspace_state(existing_install):
    rest, _project, seeded = existing_install
    [row] = rest.http.get(TABLE, params={"select": "*", "nonce": f"eq.{seeded['nonce']}"}).json()
    assert (row["origin"], row["workspace_id"], row["user_id"]) == (
        "workspace",
        seeded["workspace_id"],
        seeded["user_id"],
    )


def test_a_setup_state_may_have_no_workspace(existing_install):
    rest, _project, _seeded = existing_install
    created = rest.http.post(
        TABLE,
        json={
            "nonce": f"new-{uuid.uuid4().hex}",
            "user_id": str(uuid.uuid4()),
            "origin": "setup",
            "expires_at": EXPIRES,
        },
    )
    assert created.is_success, created.text


@pytest.mark.parametrize(
    "values",
    [
        {"origin": "setup", "workspace_id": str(uuid.uuid4())},  # a setup state names no workspace
        {"origin": "workspace"},  # a workspace state must name one
        {},  # the default origin is 'workspace', so it needs one too
        {"origin": "other"},
    ],
)
def test_the_origin_and_workspace_must_agree(existing_install, values):
    rest, _project, _seeded = existing_install
    refused = rest.http.post(
        TABLE,
        json={
            "nonce": f"bad-{uuid.uuid4().hex}",
            "user_id": str(uuid.uuid4()),
            "expires_at": EXPIRES,
            **values,
        },
    )
    assert refused.status_code in (400, 409), refused.text
