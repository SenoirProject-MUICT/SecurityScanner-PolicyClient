"""The keep-disconnected-repositories migration, proven on a database that already holds rows.

Starts only Postgres with all migrations BEFORE it, seeds a connection with repositories and a reviewed
scan, applies 20261223010000_keep_disconnected_repositories.sql as a deploy would, then disconnects.
"""

import json
import os
import shutil
import subprocess
import uuid
from pathlib import Path

import pytest

from tests.integration.test_policy_versions_migration import _run_cli

MIGRATIONS = Path(__file__).parents[2] / "supabase" / "migrations"
TARGET_MIGRATION = "20261223010000_keep_disconnected_repositories.sql"
PORT_BASE = int(os.environ.get("PD_DISCONNECT_MIGRATION_PORT_BASE", "16420"))
TABLES = ("repository_connections", "repositories", "scan_runs", "scan_findings", "scan_reviews")
ADDED = {
    "repositories": {
        "disconnected_at": None,
        "disconnected_reason": None,
        "relink_on_return": True,
        "account_login": "acme",
        "last_gap_started_at": None,
        "last_gap_ended_at": None,
    },
    "scan_runs": {"pr_title": None},
    "scan_reviews": {"pr_title": None},
}


def seed(user: str, workspace: str, connection: str, web: str, api: str, run: str) -> str:
    repository = (
        "insert into public.repositories (id, workspace_id, connection_id, provider,"
        " provider_repository_id, owner, name, full_name, html_url, is_linked) values"
        f" ('{{id}}', '{workspace}', '{connection}', 'github', {{number}}, 'acme', '{{name}}',"
        " 'acme/{name}', 'https://github.com/acme/{name}', {linked});"
    )
    return "\n".join(
        [
            f"insert into auth.users (id, email) values ('{user}', '{user}@example.com');",
            "insert into public.workspaces (id, name, created_by)"
            f" values ('{workspace}', 'Disconnect WS', '{user}');",
            "insert into public.repository_connections (id, workspace_id, provider,"
            " installation_id, account_login, account_type)"
            f" values ('{connection}', '{workspace}', 'github', 5001, 'acme', 'Organization');",
            repository.format(id=web, number=71, name="web", linked="true"),
            repository.format(id=api, number=72, name="api", linked="false"),
            "insert into public.scan_runs (id, workspace_id, repository_id, provider_run_id,"
            " run_attempt, head_sha, event_name, workflow_path, source, authority, status, verdict,"
            f" is_current_trusted) values ('{run}', '{workspace}', '{web}', 1, 1, '{'a' * 40}',"
            " 'pull_request', '.github/workflows/skillscan.yml', 'webhook', 'trusted', 'completed',"
            " 'review', true);",
            "insert into public.scan_findings (scan_run_id, path, line_start, line_end, rule_id,"
            f" severity, message) values ('{run}', 'SKILL.md', 1, 1, 'r', 'high', 'm');",
        ]
    )


def test_existing_rows_survive_and_then_outlive_their_connection():
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")

    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent
        / f"pd-disconnect-migration-{os.getpid()}"
    )
    project = workdir.name
    (workdir / "supabase" / "migrations").mkdir(parents=True)
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        if migration.name < TARGET_MIGRATION:
            shutil.copy(migration, workdir / "supabase" / "migrations" / migration.name)
    (workdir / "supabase" / "config.toml").write_text(
        f'project_id = "{project}"\n[db]\nport = {PORT_BASE + 2}\nshadow_port = {PORT_BASE}\n'
    )

    def psql(sql: str, *options: str) -> str:
        result = subprocess.run(
            ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-U", "postgres"]
            + ["-v", "ON_ERROR_STOP=1", "-qtA", *options],
            input=sql,
            capture_output=True,
            text=True,
        )
        assert result.returncode == 0, result.stderr
        return result.stdout.strip()

    def rows(table: str) -> list[dict]:
        query = f"select coalesce(json_agg(t order by t.id), '[]') from public.{table} t;"
        return json.loads(psql(query))

    started = _run_cli(workdir, "db", "start")
    assert started.returncode == 0, started.stderr
    try:
        ids = [str(uuid.uuid4()) for _ in range(6)]
        _, _, connection, web, api, _ = ids
        psql(seed(*ids))
        before = {table: rows(table) for table in TABLES}
        assert all(before.values()), before

        psql((MIGRATIONS / TARGET_MIGRATION).read_text(), "--single-transaction")

        after = {table: rows(table) for table in TABLES}
        for table, columns in ADDED.items():
            for row in after[table]:
                assert {name: row.pop(name) for name in columns} == columns, table
        assert after == before

        psql(f"delete from public.repository_connections where id = '{connection}';")

        kept = {row["id"]: row for row in rows("repositories")}
        assert [
            (kept[repo]["connection_id"], kept[repo]["is_linked"], kept[repo]["relink_on_return"])
            for repo in (web, api)
        ] == [(None, False, True), (None, False, False)]
        assert {row["disconnected_reason"] for row in kept.values()} == {"account_disconnected"}
        for table in ("scan_runs", "scan_findings", "scan_reviews"):
            left = rows(table)
            for row in left:
                row.pop("pr_title", None)
            assert left == before[table], table
    finally:
        _run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)
