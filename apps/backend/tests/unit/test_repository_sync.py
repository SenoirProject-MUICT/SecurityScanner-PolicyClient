from unittest.mock import Mock

import pytest

from policydesk_api.integrations import github
from policydesk_api.services import repository_sync
from policydesk_api.services.notification_catalogue import CATALOGUE, render
from tests.support import github_data as data


def test_a_stored_pull_request_summarises_its_files():
    row = {"id": "repo", "workspace_id": "w"}
    files = [
        github.parse_changed_file(data.changed_file(name, status))
        for name, status in [
            ("a", "added"),
            ("b", "added"),
            ("c", "modified"),
            ("d", "removed"),
            ("e", "renamed"),
        ]
    ]

    values = repository_sync.request_values(
        row, github.parse_pull_request(data.pull_request()), files
    )

    assert [values[f"files_{key}"] for key in ("added", "modified", "removed", "renamed")] == [
        2,
        1,
        1,
        1,
    ]
    assert (
        values["additions"],
        values["deletions"],
        values["workspace_id"],
        values["repository_id"],
    ) == (10, 5, "w", "repo")


def test_reconciliation_carries_on_after_one_connection_fails(monkeypatch):
    connections = [{"id": "a", "installation_id": 1}, {"id": "b", "installation_id": 2}]
    synced = []

    def sync(connection):
        synced.append(connection["id"])
        if connection["id"] == "a":
            raise github.GitHubError("nope")

    monkeypatch.setattr(repository_sync, "get_admin_client", object)
    monkeypatch.setattr(
        repository_sync.repository, "list_active_connection_rows", lambda admin: connections
    )
    monkeypatch.setattr(repository_sync, "sync_connection", sync)

    assert repository_sync.reconcile_all() == {"connections": 2, "failed": 1}
    assert synced == ["a", "b"]


@pytest.mark.parametrize(("failed", "exit_code"), [(0, 0), (1, 1)])
def test_the_reconcile_job_exits_with_1_when_anything_failed(monkeypatch, failed, exit_code):
    from policydesk_api.jobs import reconcile_repositories as job

    monkeypatch.setattr(job, "reconcile_all", lambda: {"connections": 1, "failed": failed})

    assert job.main() == exit_code


def test_request_and_file_values_strip_nul_bytes():
    row = {"id": "repo", "workspace_id": "w"}
    pr = github.parse_pull_request(data.pull_request(title="Has \x00NUL", body="before\x00after"))
    changed = github.parse_changed_file(
        {**data.changed_file("src/\x00file.py", "modified"), "patch": "@@ -1 +1 @@\n+a\x00b"}
    )

    pr_values = repository_sync.request_values(row, pr, [changed])
    file_vals = repository_sync.file_values(changed)

    assert pr_values["title"] == "Has NUL"
    assert pr_values["description"] == "beforeafter"
    assert file_vals["filename"] == "src/file.py"
    assert file_vals["patch"] == "@@ -1 +1 @@\n+ab"


def test_mirror_repositories_cleans_up_stale_requests_outside_workspace(monkeypatch):
    cleaned: list[tuple[list[str], str]] = []
    repo_obj = github.parse_repository(data.repository(101, "acme", "web"))

    class FakeApp:
        def list_installation_repositories(self, _installation_id: int):
            return [repo_obj]

    monkeypatch.setattr(repository_sync.repository, "list_repository_rows", lambda *_args: [])
    monkeypatch.setattr(
        repository_sync.repository,
        "upsert_repository_rows",
        lambda _admin, rows: [{"id": "repo-uuid-1", **r} for r in rows],
    )
    monkeypatch.setattr(
        repository_sync.repository,
        "delete_repositories_except",
        lambda *_args: None,
    )
    monkeypatch.setattr(
        repository_sync.repository,
        "delete_request_rows_outside_workspace",
        lambda _admin, repo_ids, workspace_id: cleaned.append((repo_ids, workspace_id)),
        raising=False,
    )

    connection = {"id": "conn-b", "workspace_id": "ws-b", "installation_id": 2}
    repository_sync._mirror_repositories(object(), FakeApp(), connection)

    assert cleaned == [(["repo-uuid-1"], "ws-b")]


@pytest.mark.parametrize("error", [github.GitHubNotFound("lost"), RuntimeError("unexpected")])
def test_failed_repository_sync_notifies_with_a_daily_dedupe_key(monkeypatch, error):
    update_status = Mock()
    notify = Mock()
    monkeypatch.setattr(repository_sync, "_set_sync_status", update_status)
    monkeypatch.setattr(repository_sync, "_sync_pull_requests", Mock(side_effect=error))
    monkeypatch.setattr(repository_sync.notifications, "notify_workspace", notify)
    row = {"id": "repo", "full_name": "org/repo"}
    connection = {"id": "connection", "workspace_id": "workspace"}

    for _ in range(2):
        repository_sync._sync_repository(None, None, connection, row)

    assert update_status.call_args.args[2] == "failed"
    assert notify.call_count == 2
    assert notify.call_args == notify.call_args_list[0]
    assert notify.call_args.args == ("workspace", "workspace.github_sync_failed")
    assert notify.call_args.kwargs["data"] == {"repository": "org/repo"}
    assert notify.call_args.kwargs["dedupe_key"].startswith("gh-sync-failed:repo:")


@pytest.mark.parametrize(
    ("error", "lost"),
    [
        (github.GitHubUnauthorized("lost"), True),
        (github.GitHubAccessDenied("lost"), True),
        (github.GitHubNotFound("lost"), True),
        (github.GitHubRateLimited("retry later"), False),
        (github.GitHubError("transient"), False),
    ],
)
def test_connection_sync_notifies_only_when_access_is_lost(monkeypatch, error, lost):
    notice = Mock()
    monkeypatch.setattr(repository_sync, "get_admin_client", object)
    monkeypatch.setattr(repository_sync, "get_github_app", object)
    monkeypatch.setattr(repository_sync, "_mirror_repositories", Mock(side_effect=error))
    monkeypatch.setattr(repository_sync.repository, "update_connection_sync", Mock())
    monkeypatch.setattr(repository_sync, "notify_connection_lost", notice)
    connection = {"id": "connection", "workspace_id": "workspace"}

    with pytest.raises(type(error)):
        repository_sync.sync_connection(connection)

    assert notice.call_count == int(lost)
    if lost:
        notice.assert_called_once_with(connection)


def test_repository_sync_failure_notice_works_when_access_is_intact():
    kind = CATALOGUE["workspace.github_sync_failed"]
    _, body, _ = render(kind, {"repository": "org/repo", "workspace_id": "workspace"})

    assert body == "Check the sync status in Repositories."
