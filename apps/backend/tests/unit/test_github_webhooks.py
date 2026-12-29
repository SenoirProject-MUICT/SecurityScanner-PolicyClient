"""Webhook delivery deduplication, failed-delivery redelivery, and atomic file sync."""

from unittest.mock import ANY, Mock

import pytest

from policydesk_api.repositories import repository_integrations
from policydesk_api.services import github_webhooks


class FakeDeliveryRepo:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.finished: list[tuple[str, str, str | None]] = []

    def create_delivery_row(self, admin, delivery_id: str, event: str, action: str | None):
        if delivery_id in self.rows:
            return None
        row = {
            "id": f"row-{len(self.rows) + 1}",
            "delivery_id": delivery_id,
            "event": event,
            "action": action,
            "outcome": "pending",
            "error": None,
        }
        self.rows[delivery_id] = row
        return dict(row)

    def claim_failed_delivery_row(self, admin, delivery_id: str, event: str, action: str | None):
        row = self.rows.get(delivery_id)
        if not row or row["outcome"] != "failed":
            return None
        row.update({"event": event, "action": action, "outcome": "pending", "error": None})
        return dict(row)

    def finish_delivery_row(
        self, admin, delivery_row_id: str, outcome: str, error: str | None = None
    ):
        self.finished.append((delivery_row_id, outcome, error))
        for row in self.rows.values():
            if row["id"] == delivery_row_id:
                row["outcome"] = outcome
                row["error"] = error


def test_failed_webhook_delivery_can_be_redelivered_with_same_id(monkeypatch):
    repo = FakeDeliveryRepo()
    monkeypatch.setattr(github_webhooks, "get_admin_client", object)
    monkeypatch.setattr(github_webhooks, "repository", repo)

    payload = {"action": "edited"}
    status, delivery = github_webhooks.record_delivery("guid-1", "pull_request", payload)
    assert status == "accepted"
    assert delivery is not None

    # Simulate a failed first attempt.
    repo.finish_delivery_row(None, delivery["id"], "failed", "GitHub 502")

    # Redelivery with the same X-GitHub-Delivery should be accepted again.
    retry_status, retry_delivery = github_webhooks.record_delivery(
        "guid-1", "pull_request", payload
    )
    assert retry_status == "accepted"
    assert retry_delivery is not None
    assert retry_delivery["id"] == delivery["id"]
    assert repo.rows["guid-1"]["outcome"] == "pending"


def test_processed_and_pending_webhook_deliveries_stay_duplicates(monkeypatch):
    repo = FakeDeliveryRepo()
    monkeypatch.setattr(github_webhooks, "get_admin_client", object)
    monkeypatch.setattr(github_webhooks, "repository", repo)

    payload = {"action": "synchronize"}
    status, delivery = github_webhooks.record_delivery("guid-2", "pull_request", payload)
    assert status == "accepted"
    assert delivery is not None

    # Still pending -> duplicate.
    assert github_webhooks.record_delivery("guid-2", "pull_request", payload) == ("duplicate", None)

    # Once processed -> still duplicate.
    repo.finish_delivery_row(None, delivery["id"], "processed")
    assert github_webhooks.record_delivery("guid-2", "pull_request", payload) == ("duplicate", None)


def test_replace_request_file_rows_uses_atomic_rpc():
    calls: list[tuple[str, dict]] = []

    class FakeExec:
        data = None

        def execute(self):
            return self

    class FakeAdmin:
        def rpc(self, name: str, params: dict):
            calls.append((name, params))
            return FakeExec()

    files = [
        {"filename": "a.py", "status": "modified", "additions": 1, "deletions": 0, "changes": 1}
    ]
    repository_integrations.replace_request_file_rows(FakeAdmin(), "mr-1", "ws-1", files)

    assert calls == [
        (
            "replace_merge_request_files",
            {"p_merge_request_id": "mr-1", "p_workspace_id": "ws-1", "p_files": files},
        )
    ]


@pytest.mark.parametrize("action", ["deleted", "suspend", "unsuspend"])
def test_installation_webhook_notifies_only_for_lost_connections(monkeypatch, action):
    connection = {"id": "connection", "workspace_id": "workspace", "installation_id": 7}
    notify, app = Mock(), Mock()
    monkeypatch.setattr(github_webhooks, "get_github_app", lambda: app)
    monkeypatch.setattr(
        github_webhooks, "_connection_for", lambda admin, payload, **_kw: connection
    )
    monkeypatch.setattr(github_webhooks.repository, "delete_connection_row", Mock())
    monkeypatch.setattr(github_webhooks.repository, "update_connection_status", Mock())
    monkeypatch.setattr(github_webhooks.repository_sync, "notify_connection_lost", notify)

    assert github_webhooks._handle_installation(None, {"action": action}) == "processed"
    # An uninstall also drops the installation's cached tokens.
    assert app.forget_tokens.called == (action == "deleted")
    if action == "unsuspend":
        notify.assert_not_called()
    else:
        notify.assert_called_once_with(connection)


def test_completed_scanner_delivery_uses_existing_dedupe(monkeypatch):
    deliveries = FakeDeliveryRepo()
    monkeypatch.setattr(github_webhooks, "get_admin_client", object)
    monkeypatch.setattr(github_webhooks, "repository", deliveries)
    monkeypatch.setattr(
        github_webhooks, "_scan_target", lambda *_: ({"id": "installation"}, {"id": "repo"})
    )
    client = Mock()
    monkeypatch.setattr(github_webhooks.scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(github_webhooks.scan_import, "scanner_settings", lambda *_: {})
    refresh = Mock(return_value={})
    monkeypatch.setattr(github_webhooks.scanner_status, "refresh_detection", refresh)
    importer = Mock(return_value=True)
    monkeypatch.setattr(github_webhooks.scan_import, "import_run", importer)
    run = {"id": 50629554728, "run_attempt": 2, "status": "completed"}
    payload = {"action": "completed", "workflow_run": run}
    status, delivery = github_webhooks.record_delivery("scan-delivery", "workflow_run", payload)

    assert status == "accepted" and delivery is not None
    github_webhooks.process_delivery(delivery, payload)
    assert github_webhooks.record_delivery("scan-delivery", "workflow_run", payload) == (
        "duplicate",
        None,
    )
    assert deliveries.finished == [(delivery["id"], "processed", None)]
    refresh.assert_called_once_with(ANY, {"id": "installation"}, {"id": "repo"}, webhook=True)
    assert importer.call_count == 1
    assert importer.call_args.args[1:] == (client, {"id": "repo"}, {}, run)


@pytest.mark.parametrize(
    ("ref", "outcome"), [("refs/heads/trunk", "processed"), ("refs/heads/topic", "ignored")]
)
def test_only_default_branch_pushes_refresh_scanner_detection(monkeypatch, ref, outcome):
    target = ({"id": "connection"}, {"id": "repo"})
    monkeypatch.setattr(github_webhooks, "_scan_target", lambda *_: target)
    refresh = Mock()
    monkeypatch.setattr(github_webhooks.scanner_status, "refresh_detection", refresh)
    admin = object()
    handler = github_webhooks.HANDLERS["push"][1]
    assert handler(admin, {"ref": ref, "repository": {"default_branch": "trunk"}}) == outcome
    if outcome == "processed":
        refresh.assert_called_once_with(admin, *target, webhook=True)
    else:
        refresh.assert_not_called()
