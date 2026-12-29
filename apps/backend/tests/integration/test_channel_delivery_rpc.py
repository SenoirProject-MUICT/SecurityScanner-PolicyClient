"""Integration checks for B4 channel delivery RPCs under service_role privileges (KAN-143)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from tests.integration.test_audit_log import sql
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401


def test_b4_rpcs_are_service_role_only():
    signatures = (
        "public.enqueue_channel_deliveries(integer)",
        "public.claim_channel_delivery_batch(integer)",
        "public.get_channel_delivery_target(uuid, integer)",
        "public.cancel_channel_delivery_items(uuid[], uuid, text)",
        "public.finish_channel_delivery_batch(uuid[], uuid, integer, uuid, text, text, text, integer, integer)",
        "public.list_due_announcements(timestamptz, integer)",
        "public.claim_announcement_dispatch(uuid, integer, integer)",
        "public.complete_announcement_dispatch(uuid, integer, uuid)",
        "public.release_announcement_dispatch(uuid, integer, uuid)",
        "public.list_overdue_scan_reviews(timestamptz, integer)",
        "public.claim_overdue_scan_review_reminder(uuid)",
        "public.purge_channel_deliveries()",
    )
    for signature in signatures:
        for role in ("public", "anon", "authenticated"):
            assert sql(f"select has_function_privilege('{role}', '{signature}', 'execute');") == "f"
        assert (
            sql(f"select has_function_privilege('service_role', '{signature}', 'execute');") == "t"
        )


def test_claim_overdue_scan_review_reminder_and_enqueue_work_as_service_role(
    db,
    scanner_workspace,  # noqa: F811
):
    owner, _, _, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success

    # Create a trusted scan needing review, which creates an open scan_review row.
    resp = db.rpc(
        "store_scan_attempt",
        {
            "p_connection_id": connection,
            "p_files": [],
            "p_findings": [],
            "p_run": {
                "workspace_id": workspace,
                "repository_id": repo,
                "provider_run_id": 7701,
                "run_attempt": 1,
                "pr_number": 42,
                "head_sha": "0" * 40,
                "event_name": "pull_request",
                "workflow_path": ".github/workflows/skillscan.yml",
                "source": "webhook",
                "authority": "trusted",
                "advisory_reason": None,
                "status": "completed",
                "verdict": "review",
                "content_hash": "a" * 64,
                "policy_version": "1",
                "severity_counts": {"high": 1},
                "category_counts": {"prompt-injection": 1},
                "scanner_version": "1.4.0",
                "rulepack_version": "1",
                "completed_at": (datetime.now(UTC) - timedelta(hours=25)).isoformat(),
            },
        },
    )
    assert resp.is_success, resp.text
    review = db.select("scan_reviews", repository_id=repo, pr_number=42)[0]
    review_id = review["id"]
    assignee_id = review["assignee_id"]

    # Backdate created_at so the review has waited more than 24 hours.
    sql(
        f"update public.scan_reviews set created_at = now() - interval '25 hours' "
        f"where id = '{review_id}';"
    )

    # Create an active Slack channel subscribed to overdue review reminders.
    channel_resp = db.rpc(
        "create_notification_channel",
        {
            "p_workspace_id": workspace,
            "p_provider": "slack",
            "p_label": "alerts",
            "p_webhook_hint": "wxyz",
            "p_webhook_url_ciphertext": "sealed-test-ciphertext",
            "p_key_version": 1,
            "p_hide_names": False,
            "p_enabled_events": ["workspace.scan_review_overdue"],
            "p_last_test_at": datetime.now(UTC).isoformat(),
            "p_actor_id": owner.id,
        },
    )
    assert channel_resp.is_success, channel_resp.text
    channel_id = channel_resp.json()["id"]

    # Claim runs as service_role and must succeed without permission errors on FOR SHARE OF sr.
    first_claim = db.rpc("claim_overdue_scan_review_reminder", {"p_review_id": review_id})
    assert first_claim.is_success, first_claim.text
    event_id = first_claim.json()
    assert event_id is not None

    # Idempotent: second call returns null and writes no duplicate event or bell row.
    second_claim = db.rpc("claim_overdue_scan_review_reminder", {"p_review_id": review_id})
    assert second_claim.is_success, second_claim.text
    assert second_claim.json() is None

    events = db.select(
        "notification_events",
        type="workspace.scan_review_overdue",
        dedupe_key=f"scan-review-overdue:{review_id}",
    )
    assert len(events) == 1
    assert events[0]["id"] == event_id

    bell_rows = db.select(
        "notifications",
        user_id=assignee_id,
        dedupe_key=f"scan-review-overdue:{review_id}",
    )
    assert len(bell_rows) == 1
    assert bell_rows[0]["event_id"] == event_id

    # Enqueue also runs as service_role and must succeed despite FOR UPDATE SKIP LOCKED on
    # notification_events.
    enqueue_resp = db.rpc("enqueue_channel_deliveries", {"p_limit": 200})
    assert enqueue_resp.is_success, enqueue_resp.text
    deliveries = db.select(
        "notification_channel_deliveries",
        channel_id=channel_id,
        event_id=event_id,
    )
    assert len(deliveries) == 1
    assert deliveries[0]["event_type"] == "workspace.scan_review_overdue"

    # After 90-day retention removes the event row, the durable marker still blocks re-reminders.
    sql(
        f"update public.notification_events set occurred_at = now() - interval '91 days' "
        f"where id = '{event_id}';"
    )
    purge_resp = db.rpc("purge_expired_notification_events", {"batch_size": 100})
    assert purge_resp.is_success, purge_resp.text
    assert not db.select("notification_events", id=event_id)

    listed = db.rpc(
        "list_overdue_scan_reviews",
        {"p_cutoff": (datetime.now(UTC) - timedelta(hours=24)).isoformat(), "p_limit": 200},
    )
    assert listed.is_success, listed.text
    assert review_id not in [row["id"] for row in (listed.json() or [])]

    third_claim = db.rpc("claim_overdue_scan_review_reminder", {"p_review_id": review_id})
    assert third_claim.is_success, third_claim.text
    assert third_claim.json() is None
