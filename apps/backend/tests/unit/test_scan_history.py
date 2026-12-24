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


def _history(rows):
    user = MagicMock()
    query = user.supabase.table.return_value.select.return_value
    query.eq.return_value = query
    query.order.return_value = query
    query.range.return_value.execute.return_value.data = rows
    shown = scans._scan_history(user, "w", "r", None, 0, 25)
    assert "merge_requests(provider_created_at)" in user.supabase.table().select.call_args.args[0]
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
