from unittest.mock import Mock

import httpx
import pytest

from policydesk_api.core.config import Settings
from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    GitHubRateLimited,
    GitHubUnauthorized,
    GitHubUnavailable,
)
from policydesk_api.services import repository_sync, scan_reconciliation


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


def test_force_push_refresh_keeps_the_mirror_on_the_installation_token(monkeypatch):
    """The scanner token has no statuses:read; using it for the mirror would wipe checks_state."""
    head = "b" * 40
    admin = Mock()
    admin.rpc.return_value.execute.return_value.data = True
    app = Mock()
    app.list_pull_request_files.return_value = []
    app.installation_token.return_value = "installation-token"
    client = Mock(token="scanner-token", app=app)
    client.pull_request.return_value = {"head": {"sha": head}}
    repo = {
        "id": "repo",
        "connection_id": "c",
        "is_linked": True,
        "owner": "o",
        "name": "n",
        "workspace_id": "workspace",
        "full_name": "o/n",
    }
    connection = {"id": "c", "status": "active", "installation_id": 1}
    checks = Mock(return_value="success")
    reconcile = Mock()
    upsert = Mock(return_value={"id": "row"})
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(repository_sync, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.repository, "get_repository_row", lambda *_: repo)
    monkeypatch.setattr(scan_reconciliation.repository, "get_connection_row", lambda *_: connection)
    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(repository_sync.github, "parse_pull_request", lambda _: Mock(number=5))
    monkeypatch.setattr(repository_sync, "get_checks_state", checks)
    monkeypatch.setattr(repository_sync, "request_values", Mock())
    monkeypatch.setattr(repository_sync.repository, "upsert_request_row", upsert)
    monkeypatch.setattr(repository_sync.repository, "replace_request_file_rows", Mock())
    monkeypatch.setattr(scan_reconciliation, "reconcile_repository", reconcile)

    scan_reconciliation.reconcile_pr("workspace", "repo", 5, "a" * 40)

    assert checks.call_args.args[1] == "installation-token"
    assert "token" not in app.list_pull_request_files.call_args.kwargs
    # A rerun on the same head can finish without a webhook, so the head lookup always runs.
    assert reconcile.call_args.args[2] == head


def test_a_head_claimed_by_another_pr_still_refreshes_this_prs_mirror(monkeypatch):
    head = "b" * 40
    admin = Mock()
    # The old head's claim is free, the new head was already claimed by another pull request.
    admin.rpc.return_value.execute.side_effect = [Mock(data=True), Mock(data=False)]
    client = Mock()
    client.pull_request.return_value = {"head": {"sha": head}}
    repo = {"id": "repo", "connection_id": "c", "is_linked": True}
    connection = {"id": "c", "status": "active"}
    refresh, reconcile = Mock(), Mock()
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.repository, "get_repository_row", lambda *_: repo)
    monkeypatch.setattr(scan_reconciliation.repository, "get_connection_row", lambda *_: connection)
    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(repository_sync, "refresh_scanner_pull_request", refresh)
    monkeypatch.setattr(scan_reconciliation, "reconcile_repository", reconcile)

    scan_reconciliation.reconcile_pr("workspace", "repo", 5, "a" * 40)

    refresh.assert_called_once()
    reconcile.assert_not_called()


def _catch_up(monkeypatch, failure, runs=None):
    """Three finished runs, newest first; importing run 2 raises `failure`."""
    admin, client, imported = Mock(), Mock(), []
    client.runs.return_value = runs or [
        {"id": n, "run_attempt": 1, "status": "completed", "head_sha": str(n) * 40, "path": "w"}
        for n in (3, 2, 1)
    ]
    chain = admin.table.return_value.select.return_value
    chain.eq.return_value = chain
    chain.execute.return_value.data = []

    def import_run(_admin, _client, _repo, _settings, run, **_):
        if run["id"] == 2:
            raise failure
        imported.append(run["id"])
        return True

    delivered = Mock()
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(scan_reconciliation.scan_import, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(scan_reconciliation.scan_import, "import_run", import_run)
    monkeypatch.setattr(scan_reconciliation.scan_checks, "deliver_pending", delivered)

    def run_once():
        return scan_reconciliation.reconcile_repository({}, {"id": "repo", "workspace_id": "w"})

    return run_once, imported, delivered


@pytest.mark.parametrize(
    "failure", [GitHubError("not listed yet"), GitHubNotFound("gone"), ValueError("bad")]
)
def test_a_run_that_fails_to_import_does_not_hold_up_the_others(monkeypatch, caplog, failure):
    run_once, imported, delivered = _catch_up(monkeypatch, failure)

    assert run_once() == 1
    assert imported == [3, 1]
    delivered.assert_called_once_with("repo")
    assert "run_id=2" in caplog.text
    # Nothing was recorded for it, so the next pass tries it again.
    assert run_once() == 1
    assert imported == [3, 1, 3, 1]


@pytest.mark.parametrize(
    "failure",
    [
        GitHubRateLimited("slow down"),
        GitHubUnauthorized("revoked"),
        GitHubAccessDenied("no access"),
        GitHubUnavailable("down"),
        httpx.ConnectError("database down"),
    ],
)
def test_a_failure_that_would_hit_every_run_stops_the_pass(monkeypatch, failure):
    run_once, imported, delivered = _catch_up(monkeypatch, failure)

    with pytest.raises(type(failure)):
        run_once()
    assert imported == [3]
    delivered.assert_not_called()


def test_an_older_result_of_the_same_commit_does_not_stand_in_for_a_failed_run(monkeypatch):
    same = {"status": "completed", "head_sha": "a" * 40, "path": "w"}
    runs = [
        {"id": 2, "run_attempt": 2, **same},
        {"id": 1, "run_attempt": 1, **same},
        {"id": 3, "run_attempt": 1, **same, "head_sha": "b" * 40},
    ]
    run_once, imported, _ = _catch_up(monkeypatch, GitHubError("no"), runs)

    run_once()

    # Neither run 2's earlier attempt nor the older run of that commit.
    assert imported == [3]


def test_the_nightly_job_still_counts_a_repository_with_a_failed_run(monkeypatch):
    repo = {"id": "repo", "is_linked": True}
    repositories = scan_reconciliation.repository
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", Mock)
    monkeypatch.setattr(
        repositories, "list_active_connection_rows", lambda _: [{"id": "c", "workspace_id": "w"}]
    )
    monkeypatch.setattr(repositories, "list_repository_rows", lambda *_: [repo])
    monkeypatch.setattr(scan_reconciliation, "reconcile_repository", lambda *_: 2)

    assert scan_reconciliation.reconcile_all() == 1


def _server_error(monkeypatch) -> Exception:
    """What a request raises when GitHub keeps answering 500."""
    transport = httpx.MockTransport(lambda _: httpx.Response(500))
    app = GitHubApp(Settings(), http=httpx.Client(transport=transport))
    monkeypatch.setattr("time.sleep", lambda _: None)
    try:
        app._send("GET", "https://api.github.test/x", {})
    except GitHubError as error:
        return error
    raise AssertionError("no error")


def test_a_run_github_keeps_failing_on_does_not_hold_up_the_others(monkeypatch):
    run_once, imported, delivered = _catch_up(monkeypatch, _server_error(monkeypatch))

    assert run_once() == 1
    assert imported == [3, 1]
    delivered.assert_called_once_with("repo")
    # Not stored, so the next pass asks for it again.
    assert run_once() == 1
    assert imported == [3, 1, 3, 1]


@pytest.mark.parametrize("answer", [500, 503, httpx.ConnectError("down")])
def test_github_failing_or_unreachable_is_told_apart_from_one_bad_resource(monkeypatch, answer):
    def respond(request):
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(answer)

    app = GitHubApp(Settings(), http=httpx.Client(transport=httpx.MockTransport(respond)))
    monkeypatch.setattr("time.sleep", lambda _: None)

    with pytest.raises(GitHubUnavailable):
        app._send("GET", "https://api.github.test/x", {})


def test_reconciliation_defers_blocked_notifications_until_earlier_attempts_are_stored(monkeypatch):
    admin, client = Mock(), Mock()
    # Newest blocked rerun (attempt 2) arrives before its earlier passing attempt (attempt 1).
    latest_run = {
        "id": 10,
        "run_attempt": 2,
        "status": "completed",
        "head_sha": "a" * 40,
        "path": "w",
    }
    earlier_run = {
        "id": 10,
        "run_attempt": 1,
        "status": "completed",
        "head_sha": "a" * 40,
        "path": "w",
    }
    client.runs.return_value = [latest_run]
    client.run.return_value = earlier_run
    chain = admin.table.return_value.select.return_value
    chain.eq.return_value = chain
    chain.execute.return_value.data = []

    timeline = []

    def import_run(_admin, _client, _repo, _settings, run, *, source, notify_blocked=None, **_):
        timeline.append(("import", run["id"], run["run_attempt"]))
        assert source == "reconciliation"
        assert notify_blocked is not None
        if run["run_attempt"] == 2:
            notify_blocked.append((run["id"], run["run_attempt"]))
        return True

    def notify_blocked(repo_id, run_id, attempt):
        timeline.append(("notify", repo_id, run_id, attempt))
        return True

    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(scan_reconciliation.scan_import, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(scan_reconciliation.scan_import, "import_run", import_run)
    monkeypatch.setattr(scan_reconciliation.notifications, "notify_scan_blocked", notify_blocked)

    assert scan_reconciliation.import_runs({}, {"id": "repo", "workspace_id": "w"}) == 0
    assert timeline == [
        ("import", 10, 2),
        ("import", 10, 1),
        ("notify", "repo", 10, 2),
    ]
