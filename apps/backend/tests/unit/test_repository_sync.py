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


def mirror(monkeypatch, existing: list[dict], visible: list[int]) -> dict:
    """Run the mirror step against these stored rows; returns what it asked the database to do."""
    done: dict = {"new": [], "known": [], "forgotten": set()}
    repos = [github.parse_repository(data.repository(n, f"repo-{n}", "acme")) for n in visible]

    class FakeApp:
        def list_installation_repositories(self, _installation_id: int):
            return repos

        def forget_tokens(self, *, repository_ids):
            done["forgotten"] = repository_ids

    def upsert(_admin, rows):
        for row in rows:
            done["new" if "is_linked" in row else "known"].append(row)
        return rows

    def elsewhere(_admin, workspace_id, ids):
        done["elsewhere"] = (workspace_id, ids)
        return []

    def except_(_admin, connection_id, workspace_id, keep):
        done["kept"] = (connection_id, workspace_id, keep)
        return [
            row
            for row in existing
            if row["connection_id"] == connection_id and row["provider_repository_id"] not in keep
        ]

    repository = repository_sync.repository
    monkeypatch.setattr(repository, "list_repository_rows", lambda *_args: existing)
    monkeypatch.setattr(repository, "upsert_repository_rows", upsert)
    monkeypatch.setattr(repository, "detach_repositories_elsewhere", elsewhere)
    monkeypatch.setattr(repository, "detach_repositories_except", except_)
    connection = {"id": "conn", "workspace_id": "ws", "installation_id": 2}
    repository_sync._mirror_repositories(object(), FakeApp(), connection)
    return done


def test_a_first_import_follows_everything_even_beside_unrelated_history(monkeypatch):
    old = {"provider_repository_id": 1, "connection_id": None}

    done = mirror(monkeypatch, [old], visible=[2, 3])

    assert [row["is_linked"] for row in done["new"]] == [True, True]
    assert done["known"] == []
    assert done["elsewhere"] == ("ws", [2, 3])
    assert done["kept"] == ("conn", "ws", [2, 3])


def test_a_returning_repository_keeps_its_own_link_choice_and_new_ones_wait(monkeypatch):
    returning = {"provider_repository_id": 1, "connection_id": None}

    done = mirror(monkeypatch, [returning], visible=[1, 2])

    # No link choice is sent for it: the database restores the remembered one.
    assert [row["provider_repository_id"] for row in done["known"]] == [1]
    assert [row["is_linked"] for row in done["new"]] == [False]


def test_the_tokens_of_a_repository_that_left_the_installation_are_forgotten(monkeypatch):
    gone = {"provider_repository_id": 9, "connection_id": "conn"}

    done = mirror(monkeypatch, [gone], visible=[2])

    assert done["forgotten"] == {9}


def test_repository_values_stores_metadata_and_strips_nul_bytes():
    connection = {"id": "conn-1", "workspace_id": "ws-1"}
    repo = github.parse_repository(
        data.repository(
            10,
            "api",
            "acme",
            description="Has \x00NUL",
            language="Type\x00Script",
            stargazers_count=19,
            forks_count=4,
            visibility="private",
            updated_at="2026-02-02T00:00:00Z",
        )
    )

    values = repository_sync.repository_values(connection, repo)

    assert values["description"] == "Has NUL"
    assert values["language"] == "TypeScript"
    assert values["stargazers_count"] == 19
    assert values["forks_count"] == 4
    assert values["visibility"] == "private"
    assert values["provider_updated_at"] == "2026-02-02T00:00:00Z"


def test_map_connection_serializes_repository_metadata_with_legacy_visibility_fallback(monkeypatch):
    from collections import Counter
    from types import SimpleNamespace

    from policydesk_api.services import repository_connections

    monkeypatch.setattr(
        repository_connections,
        "get_github_app",
        lambda: SimpleNamespace(
            installation_settings_url=lambda login, _type, iid: (
                f"https://github.com/{login}/settings/installations/{iid}"
            )
        ),
    )

    connection_row = {
        "id": "conn-1",
        "workspace_id": "ws-1",
        "provider": "github",
        "installation_id": 42,
        "account_login": "acme",
        "account_type": "Organization",
        "status": "active",
        "created_at": "2026-01-01T00:00:00Z",
        "sync_error": None,
        "last_synced_at": "2026-01-02T00:00:00Z",
    }
    repos = [
        {
            "id": "repo-1",
            "connection_id": "conn-1",
            "provider": "github",
            "owner": "acme",
            "name": "web",
            "full_name": "acme/web",
            "html_url": "https://github.com/acme/web",
            "default_branch": "main",
            "is_private": True,
            "description": "Web app",
            "language": "TypeScript",
            "stargazers_count": 25,
            "forks_count": 6,
            "visibility": "internal",
            "provider_updated_at": "2026-02-01T00:00:00Z",
            "is_linked": True,
            "sync_status": "succeeded",
            "sync_error": None,
            "last_synced_at": "2026-02-01T00:00:00Z",
        },
        {
            "id": "repo-2",
            "connection_id": "conn-1",
            "provider": "github",
            "owner": "acme",
            "name": "legacy",
            "full_name": "acme/legacy",
            "html_url": "https://github.com/acme/legacy",
            "default_branch": "main",
            "is_private": True,
            "is_linked": True,
            "sync_status": "idle",
            "sync_error": None,
            "last_synced_at": None,
        },
    ]

    mapped = repository_connections._map_connection(connection_row, repos, Counter({"repo-1": 2}))
    first, second = mapped["repositories"]
    assert (
        first["description"],
        first["language"],
        first["starsCount"],
        first["forksCount"],
        first["visibility"],
        first["updatedAt"],
        first["openRequestCount"],
    ) == ("Web app", "TypeScript", 25, 6, "internal", "2026-02-01T00:00:00Z", 2)
    assert (
        second["description"],
        second["language"],
        second["starsCount"],
        second["forksCount"],
        second["visibility"],
        second["updatedAt"],
    ) == (None, None, 0, 0, "private", None)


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
