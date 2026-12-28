from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from policydesk_api.schemas.scan import ScanRun
from policydesk_api.services import scan_history


def _row(attempt, started, opened, reason="base_changed"):
    return {
        **{name: None for name in ScanRun.model_fields},
        "id": str(uuid4()),
        "repository_id": str(uuid4()),
        "provider_run_id": 10,
        "run_attempt": attempt,
        "head_sha": "a" * 40,
        "workflow_path": "w",
        "status": "completed",
        "authority": "advisory",
        "advisory_reason": reason,
        "reasons": [],
        "severity_counts": {},
        "category_counts": {},
        "findings_truncated": False,
        "created_at": started,
        "started_at": started,
        "is_current_trusted": False,
        "merge_requests": {"provider_created_at": opened} if opened else None,
    }


class _Query:
    """The few query steps the history uses, over rows in memory."""

    def __init__(self, rows):
        self.rows = rows
        self.not_ = self

    def select(self, _columns):
        return self

    def eq(self, column, value):
        if column in ("pr_number", "verdict"):
            self.rows = [row for row in self.rows if row.get(column) == value]
        return self

    def in_(self, column, values):
        self.rows = [row for row in self.rows if row[column] in values]
        return self

    def is_(self, column, _null):  # only used as "not_.is_"
        self.rows = [row for row in self.rows if row[column] is not None]
        return self

    def order(self, column, desc=False):
        if column == "run_attempt":
            self.rows = sorted(self.rows, key=lambda row: row[column], reverse=desc)
        return self

    def range(self, first, last):
        self.rows = self.rows[first : last + 1]
        return self

    def execute(self):
        return MagicMock(data=self.rows)


def _user(rows):
    user = MagicMock()
    user.supabase.table.side_effect = lambda _name: _Query(rows)
    return user


def _history(rows, number=None, limit=25):
    with (
        patch.object(scan_history, "require_reviewer_or_above"),
        patch.object(scan_history, "get_admin_client"),
        patch.object(
            scan_history.integrations,
            "get_review_request_row",
            return_value={"repository_id": "r", "number": number},
        ),
    ):
        shown = scan_history.pull_request_scans(_user(rows), "w", "p", offset=0, limit=limit)
    return [run.advisory_reason for run in shown]


def test_a_run_from_before_the_pull_request_was_opened_is_given_that_reason():
    opened = "2026-12-23T02:30:00+00:00"
    rows = [
        # A re-run made after the opening still belongs to the event from before it.
        _row(2, "2026-12-23T03:00:00+00:00", opened),
        _row(1, "2026-12-23T02:00:00+00:00", opened),
    ]
    assert _history(rows) == ["opened_after_scan", "opened_after_scan"]


def test_a_changed_target_keeps_its_reason():
    early = "2026-12-23T01:00:00+00:00"
    assert _history([_row(1, "2026-12-23T02:00:00+00:00", early)]) == ["base_changed"]
    assert _history([_row(1, "2026-12-23T02:00:00+00:00", None)]) == ["base_changed"]


@pytest.mark.parametrize(
    ("opened", "reason"),
    [
        ("2026-12-23T02:30:00+00:00", "opened_after_scan"),
        ("2026-12-23T01:00:00+00:00", "base_changed"),
    ],
)
def test_without_the_pull_request_copy_the_saved_opening_time_explains(opened, reason):
    # A disconnect deletes the copy; the scan keeps when its pull request was opened.
    row = _row(1, "2026-12-23T02:00:00+00:00", None) | {"pr_opened_at": opened}
    assert _history([row]) == [reason]


def test_a_rerun_of_a_push_run_is_explained_by_its_first_attempt_outside_the_list():
    opened = "2026-12-23T02:30:00+00:00"
    rerun = _row(2, "2026-12-23T03:00:00+00:00", opened) | {"pr_number": 5}
    # Stored before the pull request existed, so it belongs to none.
    first = _row(1, "2026-12-23T02:00:00+00:00", None) | {"pr_number": None}

    assert _history([rerun, first], number=5) == ["opened_after_scan"]
    assert _history([rerun, first], limit=1) == ["opened_after_scan"]


def test_the_repository_list_reads_the_first_attempts_in_one_query():
    opened = "2026-12-23T02:30:00+00:00"
    listed = [
        {**_row(2, "2026-12-23T03:00:00+00:00", opened), "provider_run_id": n, "pr_title": None}
        for n in (10, 11)
    ]
    first = [
        {**_row(1, "2026-12-23T02:00:00+00:00", None), "provider_run_id": n, "pr_title": None}
        for n in (10, 11)
    ]
    user = _user(listed + first)
    with (
        patch.object(scan_history, "require_reviewer_or_above", return_value={"role": "reviewer"}),
        patch.object(scan_history.integrations, "get_repository_row", return_value={"id": "r"}),
    ):
        shown = scan_history.repository_scans(user, "w", "r", offset=0, limit=2, outcome=None)

    assert [run.advisory_reason for run in shown] == ["opened_after_scan"] * 2
    assert user.supabase.table.call_count == 2  # the page, then every run's attempts at once


def test_one_scan_takes_its_reason_from_the_first_attempts_start():
    opened = "2026-12-23T02:30:00+00:00"
    first = _row(1, "2026-12-23T02:00:00+00:00", opened)
    rerun = {**_row(2, "2026-12-23T03:00:00+00:00", opened), "pr_title": None}
    repo = {
        "id": rerun["repository_id"],
        "name": "n",
        "full_name": "o/n",
        "account_login": "o",
        "disconnected_at": None,
        "disconnected_reason": None,
    }
    with (
        patch.object(scan_history, "require_reviewer_or_above", return_value={"role": "reviewer"}),
        patch.object(scan_history.repository, "get_scan", return_value=rerun),
        patch.object(scan_history.repository, "list_run_attempts", return_value=[first, rerun]),
        patch.object(scan_history.integrations, "get_repository_row", return_value=repo),
    ):
        shown = scan_history.get_scan(MagicMock(), "w", rerun["id"])
    assert shown.advisory_reason == "opened_after_scan"


def test_a_block_is_earlier_by_when_it_finished_not_by_its_run_number():
    def at(run, attempt, hour, verdict, status="completed"):
        done = f"2026-12-23T{hour:02d}:00:00+00:00" if status == "completed" else None
        return {
            **_row(attempt, "2026-12-23T00:00:00+00:00", None, reason=None),
            "provider_run_id": run,
            "verdict": verdict,
            "status": status,
            "completed_at": done,
        }

    # Run 100 errored, run 101 was blocked, then run 100 was run again and passed.
    rows = [
        at(100, 1, 1, "error"),
        at(101, 1, 2, "block"),
        at(100, 2, 3, "allow"),
        at(100, 3, 4, None, status="pending"),
    ]
    with (
        patch.object(scan_history, "require_reviewer_or_above"),
        patch.object(scan_history, "get_admin_client"),
        patch.object(
            scan_history.integrations,
            "get_review_request_row",
            return_value={"repository_id": "r", "number": None},
        ),
    ):
        shown = scan_history.pull_request_scans(_user(rows), "w", "p", offset=0, limit=25)

    assert {(run.provider_run_id, run.run_attempt): run.blocked_before for run in shown} == {
        (100, 1): False,
        (101, 1): False,
        (100, 2): True,
        (100, 3): True,
    }
