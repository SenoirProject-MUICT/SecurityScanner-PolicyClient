from base64 import b64encode

import pytest

from policydesk_api.main import app

WORKFLOW = """
jobs:
  scan:
    name: Scan skills
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: scanner
        uses: SenoirProject-MUICT/SecurityScanner-Scanner/action@{sha}
      - uses: actions/upload-artifact@v4
        with:
          name: skillscan-record
          path: ${{{{ steps.scanner.outputs.audit-file }}}}
"""


def blob(content: str) -> dict:
    return {"type": "file", "encoding": "base64", "content": b64encode(content.encode()).decode()}


def test_scanner_endpoints_are_documented():
    paths = app.openapi()["paths"]
    root = "/api/v1/repositories/{repository_id}/scanner"
    assert "get" in paths[root]
    assert set(paths[f"{root}/settings"]) == {"get", "patch"}
    assert "429" in paths[f"{root}/test-connection"]["post"]["responses"]


def test_detects_pinned_action_and_job_and_upload_step():
    from policydesk_api.services.scanner_configuration import inspect_workflow

    sha = "a" * 40
    workflow = inspect_workflow(blob(WORKFLOW.format(sha=sha)), None, "skillscan-record")
    assert workflow is not None
    assert workflow.job_name == "Scan skills"
    assert workflow.pinned_sha == sha
    assert workflow.problems == []


@pytest.mark.parametrize(
    ("replace", "code"),
    [
        (("action@" + "a" * 40, "action@main"), "action_not_pinned"),
        (
            ("steps.scanner.outputs.audit-file", "steps.other.outputs.audit-file"),
            "record_upload_missing",
        ),
        (("fetch-depth: 0", "fetch-depth: 1"), "shallow_checkout"),
    ],
)
def test_workflow_reports_configuration_problems(replace, code):
    from policydesk_api.services.scanner_configuration import inspect_workflow

    workflow = inspect_workflow(
        blob(WORKFLOW.format(sha="a" * 40).replace(*replace)), "Scan skills", "skillscan-record"
    )
    assert workflow is not None
    assert [problem.code for problem in workflow.problems] == [code]


@pytest.mark.parametrize(
    ("file", "field"),
    [
        ("input: {skills: ['../escape']}", "input.skills"),
        ("job: {name: 123}", "job.name"),
        ("unexpected: true", "job.yml"),
        ("input: {skills: []}", None),
        (None, None),
    ],
)
def test_job_file_reports_the_invalid_field(file, field):
    from policydesk_api.services.scanner_configuration import inspect_job_file

    job, problem = inspect_job_file(blob(file) if file is not None else None)
    assert (problem.field if problem else None) == field
    if file is None:
        assert job.skills == ["skills/**"]
        assert not job.present


def test_advisory_record_cannot_supply_a_status_verdict():
    from policydesk_api.services.scanner_status import scan_health

    row = {
        "provider_run_id": 1,
        "run_attempt": 1,
        "verdict": "allow",
        "status": "completed",
        "is_current_trusted": False,
        "record_verdict": "allow",
        "analyzers": [],
    }
    scan, problems, active = scan_health(row, trust_enabled=True)
    assert scan.verdict is None
    assert problems == []
    assert active


def test_workflow_job_override_can_match_a_later_file_on_the_same_commit():
    from unittest.mock import Mock

    from policydesk_api.services.scanner_status import detect

    client = Mock()
    commit = "b" * 40
    conventional = ".github/workflows/skillscan.yml"
    custom = ".github/workflows/z-other.yml"
    client.branch_head.return_value = commit
    client.workflow_paths.return_value = [custom, conventional]
    workflow = WORKFLOW.format(sha="a" * 40)
    client.workflow.side_effect = lambda path, _: blob(
        workflow if path == custom else workflow.replace("Scan skills", "Different job")
    )
    client.job_file.return_value = None

    status = detect(client, {"check_name": "Scan skills"}, "trunk")
    assert status.workflow_path == custom
    assert status.job_name == "Scan skills"
    assert status.status == "detected_waiting"
    client.workflow_paths.assert_called_once_with(commit)
    assert all(call.args[1] == commit for call in client.workflow.call_args_list)
    client.job_file.assert_called_once_with(commit)


@pytest.mark.parametrize("trusted", [True, False])
def test_connection_probe_reads_latest_attempt_and_checks_trust_for_intent(monkeypatch, trusted):
    from unittest.mock import Mock

    from policydesk_api.integrations.github_actions import Actions
    from policydesk_api.services import scanner_connection

    github = Mock()
    connected = {"id": "connection", "installation_id": 1, "status": "active"}
    repo = {
        "id": "repo",
        "workspace_id": "workspace",
        "provider_repository_id": 45,
        "owner": "org",
        "name": "repo",
    }
    actions = Actions(Mock(), 1, "org/repo")
    monkeypatch.setattr(scanner_connection, "actions_for", lambda *_: actions)
    monkeypatch.setattr(scanner_connection.scan_import, "github_scans", lambda *_: github)
    path = ".github/workflows/skillscan.yml"
    stamp = "2026-12-21T00:00:00Z"
    github.default_branch.return_value = "trunk"
    github.branch_head.return_value = "b" * 40
    github.workflow_paths.return_value = [path]
    github.workflow.return_value = blob(WORKFLOW.format(sha="a" * 40))
    github.job_file.return_value = None
    github.latest_workflow_run.return_value = {
        "id": 10,
        "run_attempt": 2,
        "run_started_at": stamp,
        "status": "completed",
        "repository": {"id": 45},
    }
    github.jobs.return_value = [
        {"id": 20, "name": "Scan skills", "run_attempt": 1, "started_at": stamp},
        {"id": 21, "name": "Scan skills", "run_attempt": 2, "started_at": stamp},
    ]
    monkeypatch.setattr(
        scanner_connection.scan_import,
        "read_record",
        Mock(
            return_value=(
                {
                    "analyzers": [
                        {"name": "intent", "state": "skipped", "reason": "missing TYPESAFE_API_KEY"}
                    ]
                },
                None,
            )
        ),
    )

    is_trusted = Mock(return_value=trusted)
    admin = Mock()
    claim = admin.rpc.return_value.execute.return_value
    claim.data = {"claimed_at": stamp}
    result, retry_after = scanner_connection.test_connection(admin, connected, repo, {}, is_trusted)
    assert retry_after is None
    assert {step.key for step in result.steps if step.state == "passed"} == set(
        scanner_connection.STEPS
    )
    intent = next((step.problem for step in result.steps if step.key == "intent_analysis"), None)
    if trusted:
        assert intent is not None and intent.code == "intent_key_missing"
        assert intent.links["typesafe"] == "https://typesafe.ai/"
    else:
        assert intent is None
    is_trusted.assert_called_once_with(10, 2)
    claim.data = {
        "result": admin.table.return_value.update.call_args.args[0]["result"],
        "retry_after": 30,
    }
    is_trusted.return_value = False
    cached, retry_after = scanner_connection.test_connection(admin, connected, repo, {}, is_trusted)
    assert retry_after == 30
    assert cached.checked_at == result.checked_at
    assert all(step.key != "intent_analysis" for step in cached.steps)
    github.latest_workflow_run.assert_called_once_with(path)
    github.jobs.assert_called_once_with(10, 2, limit=100)
    github.annotations.assert_called_once_with(21, 1)


def test_connection_probe_treats_a_one_job_workflow_named_scan_as_before(monkeypatch):
    from unittest.mock import Mock

    from policydesk_api.integrations.github_actions import Actions
    from policydesk_api.services import scanner_connection

    github = Mock()
    connected = {"id": "connection", "installation_id": 1, "status": "active"}
    repo = {"id": "repo", "workspace_id": "workspace", "provider_repository_id": 45}
    repo |= {"owner": "org", "name": "repo"}
    actions = Actions(Mock(), 1, "org/repo")
    monkeypatch.setattr(scanner_connection, "actions_for", lambda *_: actions)
    monkeypatch.setattr(scanner_connection.scan_import, "github_scans", lambda *_: github)
    stamp = "2026-12-21T00:00:00Z"
    github.default_branch.return_value = "trunk"
    github.branch_head.return_value = "b" * 40
    github.workflow_paths.return_value = [".github/workflows/skillscan.yml"]
    github.workflow.return_value = blob(
        WORKFLOW.format(sha="a" * 40).replace("name: Scan skills", "name: scan")
    )
    github.job_file.return_value = None
    github.latest_workflow_run.return_value = {
        "id": 10,
        "run_attempt": 1,
        "run_started_at": stamp,
        "status": "completed",
        "head_sha": "c" * 40,
        "repository": {"id": 45},
    }
    github.jobs.return_value = [
        {"id": 21, "name": "scan", "run_attempt": 1, "started_at": stamp, "conclusion": "success"}
    ]
    github.annotations.return_value = []
    # Nothing to scan: a green job and no artifact.
    monkeypatch.setattr(
        scanner_connection.scan_import, "read_record", Mock(return_value=(None, None))
    )
    admin = Mock()
    admin.rpc.return_value.execute.return_value.data = {"claimed_at": stamp}

    result, _ = scanner_connection.test_connection(
        admin, connected, repo, {}, Mock(return_value=False)
    )

    record = next(step for step in result.steps if step.key == "record")
    assert record.state == "pending", record
    github.workflow.assert_any_call(".github/workflows/skillscan.yml", "c" * 40)


def test_connection_probe_reads_a_run_older_than_the_workflow_upgrade(monkeypatch):
    from unittest.mock import Mock

    from policydesk_api.integrations.github_actions import Actions
    from policydesk_api.services import scanner_connection
    from policydesk_api.services.scanner_setup_files import render_workflow

    github = Mock()
    connected = {"id": "connection", "installation_id": 1, "status": "active"}
    repo = {"id": "repo", "workspace_id": "workspace", "provider_repository_id": 45}
    repo |= {"owner": "org", "name": "repo"}
    actions = Actions(Mock(), 1, "org/repo")
    monkeypatch.setattr(scanner_connection, "actions_for", lambda *_: actions)
    monkeypatch.setattr(scanner_connection.scan_import, "github_scans", lambda *_: github)
    stamp = "2026-12-21T00:00:00Z"
    github.default_branch.return_value = "trunk"
    github.branch_head.return_value = "b" * 40
    github.workflow_paths.return_value = [".github/workflows/skillscan.yml"]
    upgraded = render_workflow(scanner_sha="a" * 40, mode="pr", default_branch="", app_id=42)
    # The default branch has the two-job workflow; the latest run still used the one-job one.
    github.workflow.side_effect = lambda _path, ref: blob(
        upgraded if ref == "b" * 40 else WORKFLOW.format(sha="a" * 40)
    )
    github.job_file.return_value = None
    github.latest_workflow_run.return_value = {
        "id": 10,
        "run_attempt": 1,
        "run_started_at": stamp,
        "status": "completed",
        "head_sha": "c" * 40,
        "repository": {"id": 45},
    }
    github.jobs.return_value = [
        {
            "id": 21,
            "name": "Scan skills",
            "run_attempt": 1,
            "started_at": stamp,
            "conclusion": "success",
        }
    ]
    github.annotations.return_value = []
    # Nothing to scan: a green job and no artifact.
    monkeypatch.setattr(
        scanner_connection.scan_import, "read_record", Mock(return_value=(None, None))
    )
    admin = Mock()
    admin.rpc.return_value.execute.return_value.data = {"claimed_at": stamp}

    result, _ = scanner_connection.test_connection(
        admin, connected, repo, {}, Mock(return_value=False)
    )

    record = next(step for step in result.steps if step.key == "record")
    assert record.state == "pending", record
    assert next(s for s in result.steps if s.key == "annotations").state == "passed"
    github.workflow.assert_any_call(".github/workflows/skillscan.yml", "c" * 40)


def test_symlinked_job_file_is_not_accepted(monkeypatch):
    from unittest.mock import Mock

    from policydesk_api.integrations.github_scans import GitHubScans

    client = GitHubScans(Mock(), "installation-token", "org", "repo")
    monkeypatch.setattr(
        client,
        "_json",
        Mock(
            side_effect=[
                {**blob("{}"), "sha": "1" * 40},
                [{"type": "symlink", "path": "job.yml", "sha": "2" * 40}],
            ]
        ),
    )
    assert client.job_file("b" * 40) == {"type": "unverified"}


def test_connection_probe_honors_shared_installation_rate_limit(monkeypatch):
    from unittest.mock import Mock

    from fastapi import HTTPException

    from policydesk_api.integrations.github import GitHubRateLimited
    from policydesk_api.integrations.github_actions import Actions
    from policydesk_api.services import scanner_connection

    github = Mock()
    actions = Actions(Mock(), 20, "org/repo")
    monkeypatch.setattr(scanner_connection, "actions_for", lambda *_: actions)
    monkeypatch.setattr(scanner_connection.scan_import, "github_scans", lambda *_: github)
    github.default_branch.side_effect = GitHubRateLimited(
        "GitHub rate limit reached.", retry_after=30
    )
    connection = {"id": "connection", "installation_id": 20, "status": "active"}
    repo = {
        "id": "repo",
        "workspace_id": "workspace",
        "provider_repository_id": 45,
        "owner": "org",
        "name": "repo",
    }

    admin = Mock()
    admin.rpc.return_value.execute.return_value.data = {"claimed_at": "2026-12-21T00:00:00Z"}
    for repository_id in ("repo", "another-repo"):
        with pytest.raises(HTTPException) as error:
            scanner_connection.test_connection(
                admin, connection, {**repo, "id": repository_id}, {}, Mock()
            )
        assert error.value.status_code == 429
        assert error.value.headers == {"Retry-After": "30"}
    github.default_branch.assert_called_once_with(45)
