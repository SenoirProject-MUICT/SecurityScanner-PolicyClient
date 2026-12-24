"""The reason shown for a scan is read with the pull request's opening time, under the reader's RLS."""

from tests.integration.test_scan_reviews import queue, success  # noqa: F401
from tests.integration.test_scan_tables_migration import (  # noqa: F401
    insert,
    scanner_workspace,
)


def test_a_run_from_before_the_pull_request_was_opened_is_given_that_reason(db, queue):  # noqa: F811
    owner, _, _, _, workspace, scan = queue
    repo = db.select("repositories", workspace_id=workspace)[0]["id"]
    insert(
        db,
        "merge_requests",
        {
            "workspace_id": workspace,
            "repository_id": repo,
            "provider": "github",
            "provider_request_id": 100,
            "number": 1,
            "title": "Opened after the push",
            "html_url": "https://github.com/scanner-test/repo/pull/1",
            "state": "open",
            "head_sha": "a" * 40,
            "provider_created_at": "2026-12-23T02:30:00Z",
            "provider_updated_at": "2026-12-23T02:30:00Z",
        },
    )
    scan(1, advisory=True, started_at="2026-12-23T02:00:00Z")
    db.update("scan_runs", {"advisory_reason": "base_changed"}, repository_id=repo)

    (run,) = success(owner.get(f"/repositories/{repo}/scans?workspace_id={workspace}"))

    assert run["advisory_reason"] == "opened_after_scan"
    assert db.select("scan_runs", repository_id=repo)[0]["advisory_reason"] == "base_changed"
