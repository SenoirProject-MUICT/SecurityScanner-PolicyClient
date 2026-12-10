import pytest

from policydesk_api.integrations import github
from policydesk_api.services import repository_sync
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
