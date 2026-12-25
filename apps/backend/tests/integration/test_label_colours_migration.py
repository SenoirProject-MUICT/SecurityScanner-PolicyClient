"""The label colour migration, proven on a database that already holds labels and policies.

Builds a throwaway Supabase project with all migrations BEFORE label colours, seeds labels and
policies, then applies only that file, twice. The colours it stores are compared with what the
client's own formula (libs/labels/tone.ts) gives for each name.
"""

import json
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

BACKEND = Path(__file__).parents[2]
MIGRATIONS = BACKEND / "supabase" / "migrations"
TONE = BACKEND.parent / "client" / "src" / "libs" / "labels" / "tone.ts"
TARGET_MIGRATION = "20261226000000_label_colours.sql"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT_BASE = int(os.environ.get("PD_LABEL_COLOUR_MIGRATION_PORT_BASE", "16220")) + 16 * WORKER

# The two tones the design renames; every other tone keeps its name.
STORED = {"sage": "green", "violet": "purple"}

LIBRARY = [
    "Security",
    "security ops",
    "GDPR",
    "Privacy",
    "Access control",
    "Q3 clean-up",
    "ข้อมูลส่วนบุคคล",
    "ความปลอดภัย",
    "🔒 Secrets",
    "𝔘nicode",
    "İstanbul",
    "ΟΔΟΣ",
    "ΣΟΦΙΑ ΣΤ",
    "ÉTÉ & <b>",
    "O'Brien 100%_\\",
    "x" * 32,
    *[f"Label {number}" for number in range(12)],
]


def client_colours(names: list[str]) -> dict[str, str]:
    script = (
        f"const {{ labelTone }} = await import({json.dumps(TONE.as_uri())});"
        "const names = JSON.parse(process.argv[1]);"
        "console.log(JSON.stringify(names.map((name) => labelTone(name))))"
    )
    ran = subprocess.run(
        ["node", "--experimental-strip-types", "--input-type=module", "-e", script]
        + [json.dumps(names)],
        capture_output=True,
        text=True,
    )
    assert ran.returncode == 0, ran.stderr
    return {
        name: STORED.get(tone, tone)
        for name, tone in zip(names, json.loads(ran.stdout), strict=True)
    }


def test_existing_labels_keep_their_colour_family_and_policy_only_labels_get_a_record():
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")

    workdir = (
        Path(os.environ["VERIFY_SUPABASE_WORKDIR"]).parent
        / f"pd-label-colour-migration-{os.getpid()}"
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
        workspace = rest.insert("workspaces", {"name": "Labels WS", "created_by": user_id})
        assert workspace.is_success, workspace.text
        workspace_id = workspace.json()[0]["id"]
        for name in LIBRARY:
            label = rest.insert(
                "policy_labels",
                {"workspace_id": workspace_id, "owner_id": user_id, "name": name},
            )
            assert label.is_success, f"{name}: {label.text}"
        policy_only = ["Logging", "Suppliers"]
        seeded = [
            ["gdpr", "Logging", "Suppliers"],
            ["Logging", "Security"],
            ["logging", "x", "  ", "y" * 33],
        ]
        for number, labels in enumerate(seeded):
            policy = rest.insert(
                "policies",
                {
                    "workspace_id": workspace_id,
                    "owner_id": user_id,
                    "created_by": "Ada",
                    "name": f"Policy {number}",
                    "labels": labels,
                },
            )
            assert policy.is_success, policy.text
        before = rest.select("policies", workspace_id=workspace_id)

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
            if rest.http.get("policy_labels", params={"select": "color"}).is_success:
                break
            time.sleep(0.2)

        stored = rest.select("policy_labels", workspace_id=workspace_id)
        assert sorted(label["name"] for label in stored) == sorted([*LIBRARY, *policy_only])
        assert {label["name"]: label["color"] for label in stored} == client_colours(
            [*LIBRARY, *policy_only]
        )
        assert {label["description"] for label in stored} == {""}
        added = {label["name"]: label for label in stored}["Logging"]
        assert (added["created_by"], added["owner_id"]) == ("Ada", user_id)
        # The policies themselves are not rewritten.
        by_id = {row["id"]: row for row in rest.select("policies", workspace_id=workspace_id)}
        assert by_id == {row["id"]: row for row in before}
    finally:
        if rest is not None:
            rest.close()
        _run_cli(workdir, "stop", "--no-backup")
        shutil.rmtree(workdir, ignore_errors=True)
