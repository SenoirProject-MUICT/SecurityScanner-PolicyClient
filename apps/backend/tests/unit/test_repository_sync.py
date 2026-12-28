from unittest.mock import MagicMock, Mock

import pytest

from policydesk_api.integrations import github
from policydesk_api.services import repository_sync, scan_checks, scan_reconciliation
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


@pytest.mark.parametrize("error", [github.GitHubError("nope"), RuntimeError("database")])
def test_reconciliation_carries_on_after_one_connection_fails(monkeypatch, error):
    connections = [{"id": "a", "installation_id": 1}, {"id": "b", "installation_id": 2}]
    synced = []

    def sync(connection):
        synced.append(connection["id"])
        if connection["id"] == "a":
            raise error

    monkeypatch.setattr(repository_sync, "get_admin_client", object)
    monkeypatch.setattr(
        repository_sync.repository, "list_active_connection_rows", lambda admin: connections
    )
    monkeypatch.setattr(repository_sync, "sync_connection", sync)

    assert repository_sync.reconcile_all() == {"connections": 2, "failed": 1}
    assert synced == ["a", "b"]


@pytest.mark.parametrize(("failed", "exit_code"), [(0, 0), (1, 1)])
def test_the_reconcile_job_exits_with_1_when_anything_failed(
    monkeypatch, tmp_path, failed, exit_code
):
    from policydesk_api.jobs import reconcile_repositories as job

    monkeypatch.setattr(job.runtime, "state_directory", lambda: tmp_path)
    monkeypatch.setattr(job.runtime, "ready", lambda name: True)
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
    done: dict = {"forgotten": set()}
    repos = [github.parse_repository(data.repository(n, f"repo-{n}", "acme")) for n in visible]

    class FakeApp:
        def list_installation_repositories(self, _installation_id: int):
            return repos

        def forget_tokens(self, *, repository_ids):
            done["forgotten"] = repository_ids

    def save(_admin, connection_id, workspace_id, rows, detach=()):
        done.update(saved_for=(connection_id, workspace_id), rows=rows)
        disconnected = [
            row["provider_repository_id"]
            for row in existing
            if row["connection_id"] == connection_id
            and row["provider_repository_id"] not in visible
        ]
        return {"repositories": rows, "disconnected": disconnected, "held": []}

    repository = repository_sync.repository
    monkeypatch.setattr(repository, "list_repository_rows", lambda *_args: existing)
    monkeypatch.setattr(repository, "mirror_connection_repositories", save)
    connection = {"id": "conn", "workspace_id": "ws", "installation_id": 2}
    repository_sync._mirror_repositories(object(), FakeApp(), connection)
    return done


def test_a_first_import_follows_everything_even_beside_unrelated_history(monkeypatch):
    old = {"provider_repository_id": 1, "connection_id": None}

    done = mirror(monkeypatch, [old], visible=[2, 3])

    assert done["saved_for"] == ("conn", "ws")
    assert [(row["provider_repository_id"], row["is_linked"]) for row in done["rows"]] == [
        (2, True),
        (3, True),
    ]


def test_repositories_that_appear_on_a_return_wait_in_the_picker(monkeypatch):
    returning = {"provider_repository_id": 1, "connection_id": None}

    done = mirror(monkeypatch, [returning], visible=[1, 2])

    # The database ignores this for a known row and restores the remembered choice.
    assert [row["is_linked"] for row in done["rows"]] == [False, False]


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
    connection = {"id": "connection", "workspace_id": "workspace"}
    monkeypatch.setattr(
        repository_sync.repository,
        "get_repository_row",
        lambda *_: {"connection_id": "connection"},
    )

    # Each repository has its own daily notice: one failure does not hide another's.
    for name in ("repo", "repo", "other"):
        repository_sync._sync_repository(None, None, connection, connected_row(name))

    assert update_status.call_args.args[2] == "failed"
    assert notify.call_count == 3
    first, again, other = notify.call_args_list
    assert first.args == ("workspace", "workspace.github_sync_failed")
    assert first.kwargs["data"] == {"repository": "org/repo"}
    assert first.kwargs["dedupe_key"] == again.kwargs["dedupe_key"]
    assert first.kwargs["dedupe_key"].startswith("gh-sync-failed:repo:")
    assert other.kwargs["dedupe_key"].startswith("gh-sync-failed:other:")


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


def connected_row(row_id: str, **values) -> dict:
    return {"id": row_id, "full_name": f"org/{row_id}", "connection_id": "connection"} | values


@pytest.mark.parametrize("entry", ["whole connection", "newly linked"])
def test_an_import_stops_touching_repositories_that_were_disconnected(monkeypatch, entry):
    """A disconnect during a long import: no token is fetched for what is left."""
    rows = [connected_row(name, is_linked=True) for name in ("first", "second", "third")]
    stored = {row["id"]: dict(row) for row in rows}
    imported = []

    def importing(_admin, _app, _connection, row):
        imported.append(row["id"])
        for value in stored.values():
            value["connection_id"] = None

    monkeypatch.setattr(repository_sync, "get_admin_client", object)
    monkeypatch.setattr(repository_sync, "get_github_app", object)
    monkeypatch.setattr(repository_sync, "_mirror_repositories", lambda *_: rows)
    monkeypatch.setattr(repository_sync.repository, "list_repository_rows", lambda *_: rows)
    monkeypatch.setattr(
        repository_sync.repository, "get_repository_row", lambda _a, row_id, _w: stored[row_id]
    )
    monkeypatch.setattr(repository_sync.repository, "update_repository_rows", Mock())
    monkeypatch.setattr(repository_sync.repository, "update_connection_sync", Mock())
    monkeypatch.setattr(repository_sync, "_sync_repository", importing)
    connection = {"id": "connection", "workspace_id": "workspace"}

    if entry == "whole connection":
        repository_sync.sync_connection(connection)
    else:
        repository_sync.sync_repositories(connection, [row["id"] for row in rows])

    assert imported == ["first"]


def test_a_repository_disconnected_mid_import_is_not_reported_as_failed(monkeypatch):
    update_status = Mock()
    notify = Mock()
    monkeypatch.setattr(repository_sync, "_set_sync_status", update_status)
    monkeypatch.setattr(
        repository_sync, "_sync_pull_requests", Mock(side_effect=github.GitHubNotFound("gone"))
    )
    monkeypatch.setattr(
        repository_sync.repository,
        "get_repository_row",
        lambda *_: {"connection_id": None},
    )
    monkeypatch.setattr(repository_sync.notifications, "notify_workspace", notify)
    connection = {"id": "connection", "workspace_id": "workspace"}

    repository_sync._sync_repository(None, None, connection, connected_row("repo"))

    assert [call.args[2] for call in update_status.call_args_list] == ["syncing"]
    notify.assert_not_called()


def test_a_sync_status_is_only_written_while_the_row_is_still_connected(monkeypatch):
    update = Mock()
    monkeypatch.setattr(repository_sync.repository, "update_repository_row", update)

    repository_sync._set_sync_status(None, connected_row("repo", workspace_id="w"), "succeeded")

    assert update.call_args.kwargs == {"connection_id": "connection"}


GAP = {"last_gap_ended_at": "2026-12-24T00:00:00Z", "last_synced_at": None}
HEADS = ["a" * 40, "b" * 40]


def resync(
    monkeypatch, row: dict, *, scanned: bool = True, outage: bool = False, real_imports=False
) -> list[str]:
    """One repository sync, as the order of what it did."""
    events: list[str] = []

    def pulls(*_):
        events.append("pull requests")
        return HEADS

    def imports(_connection, _repo, head, **_):
        if outage:
            raise github.GitHubUnavailable("GitHub could not be reached.")
        events.append(f"scans of {head[0]}")

    monkeypatch.setattr(
        repository_sync, "_set_sync_status", lambda _a, _r, status, *_: events.append(status)
    )
    monkeypatch.setattr(repository_sync, "_sync_pull_requests", pulls)
    monkeypatch.setattr(repository_sync.scan_reviews, "has_scans", lambda *_: scanned)
    if not real_imports:
        monkeypatch.setattr(scan_reconciliation, "import_runs", imports)
    monkeypatch.setattr(scan_checks, "deliver_pending", lambda _id: events.append("send"))
    monkeypatch.setattr(repository_sync.repository, "get_repository_row", lambda *_: row)
    monkeypatch.setattr(repository_sync.notifications, "notify_workspace", Mock())
    connection = {"id": "connection", "workspace_id": "workspace"}
    repository_sync._sync_repository(None, None, connection, row)
    return events


def test_after_a_gap_every_open_head_is_imported_before_anything_is_sent(monkeypatch):
    row = connected_row("repo", workspace_id="workspace", **GAP)

    assert resync(monkeypatch, row) == [
        "syncing",
        "pull requests",
        "scans of a",
        "scans of b",
        "send",
        "succeeded",
    ]


def test_nothing_is_sent_and_the_next_sync_tries_again_when_scans_cannot_be_read(monkeypatch):
    row = connected_row("repo", workspace_id="workspace", **GAP)

    assert resync(monkeypatch, row, outage=True) == ["syncing", "pull requests", "failed"]


def test_a_server_error_on_one_run_still_fails_the_first_sync_after_a_gap(monkeypatch):
    """A later pass may skip such a run, but this catch-up is never repeated once it succeeds."""
    client, asked = Mock(), []
    client.runs.side_effect = lambda head_sha, **_: [
        {"id": n, "run_attempt": 1, "status": "completed", "head_sha": head_sha, "path": str(n)}
        for n in (2, 1)
    ]

    def import_run(_admin, _client, _repo, _settings, run, **_):
        asked.append((run["head_sha"][0], run["id"]))
        if asked[-1] == ("a", 2):
            raise github.GitHubServerError("GitHub returned an unexpected error.")
        return True

    reads = scan_reconciliation.scan_import
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", MagicMock)
    monkeypatch.setattr(reads, "github_scans", lambda *_: client)
    monkeypatch.setattr(reads, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(reads, "import_run", import_run)
    row = connected_row("repo", workspace_id="workspace", **GAP)

    events = resync(monkeypatch, row, real_imports=True)

    assert asked == [("a", 2), ("a", 1), ("b", 2), ("b", 1)]  # the rest is still imported
    assert events == ["syncing", "pull requests", "failed"]  # and nothing is sent


@pytest.mark.parametrize(
    ("values", "scanned"),
    [
        ({"last_gap_ended_at": None, "last_synced_at": None}, True),
        (GAP | {"last_synced_at": "2026-12-24T01:00:00Z"}, True),
        (GAP, False),
    ],
)
def test_scans_are_only_imported_for_the_first_sync_after_a_gap(monkeypatch, values, scanned):
    row = connected_row("repo", workspace_id="workspace", **values)

    assert resync(monkeypatch, row, scanned=scanned) == ["syncing", "pull requests", "succeeded"]


def test_repositories_are_only_marked_busy_while_still_connected(monkeypatch):
    """A disconnect at this instant must not leave one shown as syncing."""
    mark = Mock()
    rows = [connected_row("repo", is_linked=True)]
    monkeypatch.setattr(repository_sync, "get_admin_client", object)
    monkeypatch.setattr(repository_sync, "get_github_app", object)
    monkeypatch.setattr(repository_sync, "_mirror_repositories", lambda *_: rows)
    monkeypatch.setattr(repository_sync.repository, "update_repository_rows", mark)
    monkeypatch.setattr(repository_sync.repository, "update_connection_sync", Mock())
    monkeypatch.setattr(repository_sync, "_still_connected", lambda *_: False)

    repository_sync.sync_connection({"id": "connection", "workspace_id": "workspace"})

    assert mark.call_args.kwargs == {"connection_id": "connection"}


def test_store_pull_request_rechecks_current_blocked_scan(monkeypatch):
    app = Mock()
    app.list_pull_request_files.return_value = []
    app.installation_token.return_value = "tok"
    pr = Mock(
        number=42,
        title="PR",
        body="",
        html_url="https://github.com/o/r/pull/42",
        state="open",
        is_draft=False,
        author_login="a",
        author_avatar_url=None,
        source_branch="f",
        target_branch="main",
        head_sha="a" * 40,
        base_sha="b" * 40,
        created_at="2026-12-28T00:00:00Z",
        updated_at="2026-12-28T00:00:00Z",
        closed_at=None,
        merged_at=None,
    )
    recheck = Mock(return_value=True)
    monkeypatch.setattr(repository_sync, "get_checks_state", lambda *_: "failure")
    monkeypatch.setattr(repository_sync.repository, "upsert_request_row", lambda *_: {"id": "mr-1"})
    monkeypatch.setattr(repository_sync.repository, "replace_request_file_rows", Mock())
    monkeypatch.setattr(repository_sync.notifications, "notify_current_blocked_scan", recheck)

    repository_sync._store_pull_request(
        object(),
        app,
        {"id": "conn", "installation_id": 1, "workspace_id": "ws"},
        connected_row("repo", workspace_id="ws", owner="org", name="repo"),
        pr,
    )

    recheck.assert_called_once_with("repo", 42)
