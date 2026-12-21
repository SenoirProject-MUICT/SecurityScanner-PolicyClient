from unittest.mock import Mock

from policydesk_api.services import scan_reconciliation


def test_pr_throttle_runs_before_github_requests(monkeypatch):
    admin = Mock()
    admin.rpc.return_value.execute.return_value.data = False
    github = Mock()
    repo = {"id": "repo", "connection_id": "installation", "is_linked": True}
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.repository, "get_repository_row", lambda *_: repo)
    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", github)

    scan_reconciliation.reconcile_pr("workspace", "repo", 5, "a" * 40)

    admin.rpc.assert_called_once()
    github.assert_not_called()


def test_reconciliation_skips_terminal_attempts_and_bounds_history(monkeypatch):
    admin = Mock()
    client = Mock()
    importer = Mock(return_value=True)
    run = {"id": 10, "run_attempt": 50, "status": "completed"}
    client.runs.return_value = [run]
    chain = admin.table.return_value.select.return_value
    chain.eq.return_value = chain
    chain.execute.return_value.data = [{"run_attempt": 50, "record_retry_until": None}]
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(scan_reconciliation.scan_import, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(scan_reconciliation.scan_import, "import_run", importer)

    scan_reconciliation.reconcile_repository({}, {"id": "repo", "workspace_id": "workspace"})

    assert [call.args for call in client.run.call_args_list] == [(10, a) for a in (49, 48, 47, 46)]
    assert importer.call_count == 4
