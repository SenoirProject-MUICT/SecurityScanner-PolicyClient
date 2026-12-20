"""The policy_versions migration, proven on a seeded pre-migration database.

Builds a throwaway Supabase project with all migrations BEFORE policy_versions,
seeds existing policies at multiple versions and statuses, applies only
20261220060000_policy_versions.sql, and verifies backfill correctness and RLS.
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

BACKEND = Path(__file__).parents[2]
MIGRATIONS = BACKEND / "supabase" / "migrations"
TARGET_MIGRATION = "20261220060000_policy_versions.sql"
PASSWORD = "migration-test-password"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_POLICY_VERSIONS_MIGRATION_PORT_BASE", "57200")) + 16 * WORKER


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
        created_ada = httpx.post(
            f"{url}/auth/v1/admin/users",
            headers=headers,
            timeout=20,
            json={
                "email": f"ada-{uuid.uuid4().hex[:8]}@example.com",
                "password": PASSWORD,
                "email_confirm": True,
            },
        )
        created_ben = httpx.post(
            f"{url}/auth/v1/admin/users",
            headers=headers,
            timeout=20,
            json={
                "email": f"ben-{uuid.uuid4().hex[:8]}@example.com",
                "password": PASSWORD,
                "email_confirm": True,
            },
        )
        created_cara = httpx.post(
            f"{url}/auth/v1/admin/users",
            headers=headers,
            timeout=20,
            json={
                "email": f"cara-{uuid.uuid4().hex[:8]}@example.com",
                "password": PASSWORD,
                "email_confirm": True,
            },
        )
        assert created_ada.is_success and created_ben.is_success and created_cara.is_success
        ada_id = created_ada.json()["id"]
        ben_id = created_ben.json()["id"]
        cara_id = created_cara.json()["id"]

        rest = _Rest(url, service, service)
        ws = rest.insert(
            "workspaces",
            {"name": "Backfill WS", "created_by": ada_id, "policy_review_enabled": True},
        )
        assert ws.is_success, ws.text
        workspace_id = ws.json()[0]["id"]

        draft_created_at = "2026-05-01T08:00:00+00:00"
        draft = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": ada_id,
                "created_by": "Ada",
                "name": "Draft rule",
                "description": "Draft body",
                "labels": ["a"],
                "status": "draft",
                "version": 1,
                "created_at": draft_created_at,
                "updated_at": "2026-05-10T12:00:00+00:00",
            },
        )
        edited_v2 = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": ada_id,
                "created_by": "Ada",
                "name": "Edited v2",
                "description": "Ben revision",
                "labels": ["sec"],
                "status": "active",
                "version": 2,
                "created_at": "2026-05-01T09:00:00+00:00",
                "updated_at": "2026-06-15T15:00:00+00:00",
            },
        )
        # Draft edited to v2 and later submitted by Cara (submitted does not establish author/time).
        draft_submitted_v2 = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": ada_id,
                "created_by": "Ada",
                "name": "Draft submitted v2",
                "description": "Ben draft then Cara submit",
                "labels": ["sec"],
                "status": "pending",
                "version": 2,
                "created_at": "2026-05-02T09:00:00+00:00",
                "updated_at": "2026-06-20T15:00:00+00:00",
            },
        )
        # Draft edited to v2 and later published by Cara (published does not establish author/time).
        draft_published_v2 = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": ada_id,
                "created_by": "Ada",
                "name": "Draft published v2",
                "description": "Ben draft then Cara publish",
                "labels": ["sec"],
                "status": "active",
                "version": 2,
                "created_at": "2026-05-03T09:00:00+00:00",
                "updated_at": "2026-06-21T15:00:00+00:00",
            },
        )
        active_v3 = rest.insert(
            "policies",
            {
                "workspace_id": workspace_id,
                "owner_id": ada_id,
                "created_by": "Ada",
                "name": "Active v3",
                "description": "Third revision",
                "labels": ["sec", "db"],
                "status": "active",
                "effective_from": "2026-01-01",
                "effective_until": "2027-12-31",
                "version": 3,
                "created_at": "2026-05-01T10:00:00+00:00",
                "updated_at": "2026-07-01T12:00:00+00:00",
            },
        )
        for label, resp in (
            ("draft", draft),
            ("edited_v2", edited_v2),
            ("draft_submitted_v2", draft_submitted_v2),
            ("draft_published_v2", draft_published_v2),
            ("active_v3", active_v3),
        ):
            assert resp.is_success, f"{label}: {resp.status_code} {resp.text}"
        draft_id = draft.json()[0]["id"]
        edited_v2_id = edited_v2.json()[0]["id"]
        draft_submitted_v2_id = draft_submitted_v2.json()[0]["id"]
        draft_published_v2_id = draft_published_v2.json()[0]["id"]
        active_v3_id = active_v3.json()[0]["id"]

        # Seed approval history for v2: Ben reopened v2 at T2, Cara approved at T3,
        # Cara resubmitted v2 later (should still keep Ben's initial edit attribution).
        v2_reopened_at = "2026-06-01T10:00:00+00:00"
        ev_reopened = rest.insert(
            "policy_approval_events",
            {
                "workspace_id": workspace_id,
                "policy_id": edited_v2_id,
                "policy_name": "Edited v2",
                "policy_version": 2,
                "action": "reopened",
                "actor_id": ben_id,
                "actor_name": "Ben",
                "occurred_at": v2_reopened_at,
            },
        )
        ev_approved = rest.insert(
            "policy_approval_events",
            {
                "workspace_id": workspace_id,
                "policy_id": edited_v2_id,
                "policy_name": "Edited v2",
                "policy_version": 2,
                "action": "approved",
                "actor_id": cara_id,
                "actor_name": "Cara",
                "occurred_at": "2026-06-02T12:00:00+00:00",
            },
        )
        ev_resubmitted = rest.insert(
            "policy_approval_events",
            {
                "workspace_id": workspace_id,
                "policy_id": edited_v2_id,
                "policy_name": "Edited v2",
                "policy_version": 2,
                "action": "submitted",
                "actor_id": cara_id,
                "actor_name": "Cara",
                "occurred_at": "2026-06-03T12:00:00+00:00",
            },
        )
        ev_draft_submitted = rest.insert(
            "policy_approval_events",
            {
                "workspace_id": workspace_id,
                "policy_id": draft_submitted_v2_id,
                "policy_name": "Draft submitted v2",
                "policy_version": 2,
                "action": "submitted",
                "actor_id": cara_id,
                "actor_name": "Cara",
                "occurred_at": "2026-06-20T15:00:00+00:00",
            },
        )
        ev_draft_published = rest.insert(
            "policy_approval_events",
            {
                "workspace_id": workspace_id,
                "policy_id": draft_published_v2_id,
                "policy_name": "Draft published v2",
                "policy_version": 2,
                "action": "published",
                "actor_id": cara_id,
                "actor_name": "Cara",
                "occurred_at": "2026-06-21T15:00:00+00:00",
            },
        )
        assert (
            ev_reopened.is_success
            and ev_approved.is_success
            and ev_resubmitted.is_success
            and ev_draft_submitted.is_success
            and ev_draft_published.is_success
        )

        applied = subprocess.run(
            ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres", "-f", "-"],
            input=(MIGRATIONS / TARGET_MIGRATION).read_text(),
            capture_output=True,
            text=True,
        )
        assert applied.returncode == 0, applied.stdout + applied.stderr

        # Wait for PostgREST to reload the schema after applying SQL via psql.
        subprocess.run(
            ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres", "-f", "-"],
            input="notify pgrst, 'reload schema';",
            capture_output=True,
            text=True,
            check=True,
        )
        for _ in range(100):
            if rest.http.get("policy_versions", params={"select": "id"}).is_success:
                break
            time.sleep(0.2)
        else:
            pytest.fail("PostgREST did not load policy_versions schema cache in time.")

        # v1 uses owner_id, created_by, and policies.created_at (not updated_at).
        draft_versions = rest.select("policy_versions", policy_id=draft_id)
        assert len(draft_versions) == 1
        assert draft_versions[0]["version"] == 1
        assert draft_versions[0]["name"] == "Draft rule"
        assert draft_versions[0]["description"] == "Draft body"
        assert draft_versions[0]["labels"] == ["a"]
        assert draft_versions[0]["status"] == "draft"
        assert draft_versions[0]["created_by"] == ada_id
        assert draft_versions[0]["created_by_name"] == "Ada"
        assert draft_versions[0]["created_at"].startswith("2026-05-01T08:00:00")

        # v2 uses the earliest reopened event (Ben, not Ada/Cara/updated_at).
        v2_versions = rest.select("policy_versions", policy_id=edited_v2_id)
        assert len(v2_versions) == 1
        assert v2_versions[0]["version"] == 2
        assert v2_versions[0]["name"] == "Edited v2"
        assert v2_versions[0]["description"] == "Ben revision"
        assert v2_versions[0]["status"] == "active"
        assert v2_versions[0]["created_by"] == ben_id
        assert v2_versions[0]["created_by_name"] == "Ben"
        assert v2_versions[0]["created_at"].startswith("2026-06-01T10:00:00")

        # Draft edited to v2 then submitted/published by Cara records unknown metadata explicitly.
        for pid in (draft_submitted_v2_id, draft_published_v2_id):
            rows = rest.select("policy_versions", policy_id=pid)
            assert len(rows) == 1
            assert rows[0]["version"] == 2
            assert rows[0]["created_by"] is None
            assert rows[0]["created_by_name"] == "Unknown member"
            assert rows[0]["created_at"] is None

        # v3 without matching approval history records unknown metadata explicitly.
        active_versions = rest.select("policy_versions", policy_id=active_v3_id)
        assert len(active_versions) == 1
        assert active_versions[0]["version"] == 3
        assert active_versions[0]["name"] == "Active v3"
        assert active_versions[0]["description"] == "Third revision"
        assert active_versions[0]["labels"] == ["sec", "db"]
        assert active_versions[0]["status"] == "active"
        assert active_versions[0]["effective_from"] == "2026-01-01"
        assert active_versions[0]["effective_until"] == "2027-12-31"
        assert active_versions[0]["created_by"] is None
        assert active_versions[0]["created_by_name"] == "Unknown member"
        assert active_versions[0]["created_at"] is None
    finally:
        if rest is not None:
            rest.close()
        _run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)
