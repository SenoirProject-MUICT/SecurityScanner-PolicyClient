"""Importing runs of the two-job workflow: the job colour never carries the verdict."""

import base64
from unittest.mock import Mock

import pytest

from policydesk_api.services import scan_import
from policydesk_api.services.scanner_setup_files import render_workflow

SHA = "a" * 40
PATH = ".github/workflows/skillscan.yml"
FRESH = {"run_attempt": 1, "started_at": "2026-12-22T00:00:10Z"}
SCAN = {**FRESH, "id": 1, "name": "scan", "conclusion": "success"}
DECISION = {**FRESH, "id": 2, "name": "decision", "conclusion": "failure"}
TEMPLATE = render_workflow(scanner_sha=SHA, mode="pr", default_branch="main", app_id=4242)
RECORD = {
    "verdict": "review",
    "reasons": ["review-threshold"],
    "finding_counts": {},
    "category_counts": {},
    "file_hashes": {},
    "policy_source": "default",
}


def _blob(text):
    return {
        "type": "file",
        "encoding": "base64",
        "sha": "c" * 40,
        "content": base64.b64encode(text.encode()).decode(),
    }


def _import(
    monkeypatch, jobs, *, text=TEMPLATE, attempt=1, notice=None, record=None, settings=None
):
    admin, client = Mock(), Mock()
    client.jobs.return_value = jobs
    client.annotations.return_value = (
        [{"title": "zentra-exit-code", "message": notice, "annotation_level": "notice"}]
        if notice
        else []
    )
    client.workflow.return_value = _blob(text)
    client.default_branch.return_value = "main"
    run = {
        "id": 10,
        "run_attempt": attempt,
        "head_sha": "a" * 40,
        "path": PATH,
        "event": "pull_request",
        "status": "completed",
        "conclusion": "failure",
        "run_started_at": "2026-12-22T00:00:00Z" if attempt == 1 else "2026-12-22T00:30:00Z",
        "updated_at": "2026-12-22T01:00:00Z",
        "repository": {"id": 1},
        "head_repository": {"id": 1},
    }
    repo = {"id": "r", "workspace_id": "w", "provider_repository_id": 1, "connection_id": "c"}
    monkeypatch.setattr(scan_import, "_pull_request", lambda *_: {})
    monkeypatch.setattr(scan_import, "read_record", lambda *_: (record, None))
    result = scan_import.import_run(
        admin,
        client,
        repo,
        {"detected_workflow_path": PATH, **(settings or {})},
        run,
        source="webhook",
    )
    stored = admin.rpc.call_args_list[0].args[1]["p_run"] if admin.rpc.called else None
    return result, stored


@pytest.mark.parametrize("verdict", ["review", "block"])
def test_a_green_scan_job_keeps_the_verdict_of_the_audit_record(monkeypatch, verdict):
    _, stored = _import(
        monkeypatch, [SCAN, DECISION], record={**RECORD, "verdict": verdict}, notice="1"
    )
    assert (stored["verdict"], stored["authority"]) == (verdict, "trusted")


@pytest.mark.parametrize("notice", ["1", "2", None])
def test_a_green_scan_job_without_a_record_is_an_error(monkeypatch, notice):
    _, stored = _import(monkeypatch, [SCAN, DECISION], notice=notice)
    assert stored["verdict"] == "error"


def test_a_clean_exit_without_a_record_is_nothing_to_scan(monkeypatch):
    _, stored = _import(monkeypatch, [SCAN, DECISION], notice="0")
    assert stored["verdict"] == "nothing_to_scan"


def test_the_scan_job_is_found_despite_an_old_job_name_setting(monkeypatch):
    _, stored = _import(
        monkeypatch, [SCAN, DECISION], record=RECORD, settings={"check_name": "skillscan"}
    )
    assert (stored["verdict"], stored["check_run_id"]) == ("review", 1)


def test_an_edited_decision_job_is_not_trusted(monkeypatch):
    text = TEMPLATE.replace('say "Approved in Zentra."', 'say "ok"')
    _, stored = _import(monkeypatch, [SCAN, DECISION], text=text, record=RECORD)
    assert (stored["authority"], stored["advisory_reason"]) == ("advisory", "workflow_changed")


@pytest.mark.parametrize("listed", [[SCAN], []])
def test_a_re_run_of_only_the_decision_job_imports_nothing(monkeypatch, listed):
    rerun = {**DECISION, "run_attempt": 2, "started_at": "2026-12-22T00:30:05Z"}
    result, stored = _import(monkeypatch, [*listed, rerun], attempt=2, record=RECORD)
    assert (result, stored) == (None, None)


def test_reconciliation_looks_past_a_decision_only_re_run(monkeypatch):
    from policydesk_api.services import scan_reconciliation

    admin, client = Mock(), Mock()
    query = admin.table.return_value.select.return_value
    query.eq.return_value = query
    query.execute.return_value.data = []
    client.runs.return_value = [{"id": 10, "run_attempt": 2, "status": "completed"}]
    client.run.return_value = {"id": 10, "run_attempt": 1}
    importer = Mock(side_effect=[None, True])
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.scan_import, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(scan_reconciliation.scan_import, "import_run", importer)
    scan_reconciliation.reconcile_repository({}, {"id": "r", "workspace_id": "w"}, client=client)
    assert [call.args[4]["run_attempt"] for call in importer.call_args_list] == [2, 1]


@pytest.mark.parametrize(("notice", "state"), [("0", "pending"), ("1", "failed")])
def test_connection_probe_uses_the_attempt_that_scanned_and_not_the_job_colour(
    monkeypatch, notice, state
):
    from policydesk_api.services import scanner_connection

    client = Mock()
    client.default_branch.return_value = "main"
    client.branch_head.return_value = "b" * 40
    client.workflow_paths.return_value = [PATH]
    client.workflow.return_value = _blob(TEMPLATE)
    client.job_file.return_value = None
    run = {"id": 10, "status": "completed", "repository": {"id": 1}, "head_sha": "c" * 40}
    client.latest_workflow_run.return_value = {
        **run,
        "run_attempt": 2,
        "run_started_at": "2026-12-22T00:30:00Z",
    }
    client.run.return_value = {**run, "run_attempt": 1, "run_started_at": "2026-12-22T00:00:00Z"}
    rerun = {**DECISION, "run_attempt": 2, "started_at": "2026-12-22T00:30:05Z"}
    client.jobs.side_effect = lambda _run, attempt, **_: (
        [SCAN, DECISION] if attempt == 1 else [SCAN, rerun]
    )
    client.annotations.return_value = [{"title": "zentra-exit-code", "message": notice}]
    read = Mock(return_value=(None, None))
    monkeypatch.setattr(scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(scan_import, "read_record", read)
    repo = {"id": "r", "provider_repository_id": 1, "owner": "o", "name": "n"}
    snapshot = scanner_connection._probe({}, repo, {}, lambda *_: True)
    steps = {step.key: step.state for step in snapshot.steps}
    assert (steps["annotations"], steps["record"]) == ("passed", state)
    assert read.call_args.args[1]["run_attempt"] == 1


@pytest.mark.parametrize(
    ("base", "reason"),
    [("same", None), (None, None), ("edited", "workflow_changed")],
)
def test_trust_compares_the_workflow_on_the_target_branch_too(base, reason):
    blobs = {"same": "a" * 40, "edited": "b" * 40, None: None}
    assert scan_import.authority_for(True, 1, 1, "a" * 40, "a" * 40, blobs[base]) == reason
