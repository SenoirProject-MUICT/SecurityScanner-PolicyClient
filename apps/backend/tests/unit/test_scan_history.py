from unittest.mock import MagicMock
from uuid import uuid4

from policydesk_api.api.v1.routes import scans


def _row(attempt, started, opened, reason="base_changed"):
    return {
        **{name: None for name in scans.ScanRun.model_fields},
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
        if column == "pr_number":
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


def _history(rows, number=None, limit=25):
    user = MagicMock()
    user.supabase.table.side_effect = lambda _name: _Query(rows)
    shown = scans._scan_history(user, "w", "r", number, 0, limit)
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


def test_a_rerun_of_a_push_run_is_explained_by_its_first_attempt_outside_the_list():
    opened = "2026-12-23T02:30:00+00:00"
    rerun = _row(2, "2026-12-23T03:00:00+00:00", opened) | {"pr_number": 5}
    # Stored before the pull request existed, so it belongs to none.
    first = _row(1, "2026-12-23T02:00:00+00:00", None) | {"pr_number": None}

    assert _history([rerun, first], number=5) == ["opened_after_scan"]
    assert _history([rerun, first], limit=1) == ["opened_after_scan"]
