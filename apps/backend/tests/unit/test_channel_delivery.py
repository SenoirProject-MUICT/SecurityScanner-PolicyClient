"""Unit tests for B4 Slack, Discord, and scheduled announcement delivery (KAN-143)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest

from policydesk_api.core.webhook_destination import (
    send_webhook_json,
    validate_webhook_url,
)
from policydesk_api.jobs import (
    deliver_notifications,
    runner,
    scan_review_reminders,
)
from policydesk_api.repositories import channel_deliveries as repo
from policydesk_api.services import (
    channel_delivery,
    notification_channels,
    webhook_payloads,
)

SLACK_TOKEN = "abcdefghijklmnopqrstuvwx"
SLACK_URL = f"https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}"
DISCORD_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-1234"
DISCORD_URL = f"https://discord.com/api/webhooks/123456789012345678/{DISCORD_TOKEN}"

WS_ID = "00000000-0000-0000-0000-000000000010"
CH_ID = "00000000-0000-0000-0000-000000000020"
OWNER_ID = "00000000-0000-0000-0000-000000000030"
REVIEW_ID = "00000000-0000-0000-0000-000000000040"
REPO_ID = "00000000-0000-0000-0000-000000000050"
POLICY_ID = "00000000-0000-0000-0000-000000000060"
ANN_ID = "00000000-0000-0000-0000-000000000070"


@pytest.fixture(autouse=True)
def keys(settings_env):
    settings_env(
        supabase_url="http://supabase.invalid",
        supabase_service_role_key="unit-service-key",
        notification_encryption_key="unit-notif-key-for-b4-delivery",
    )


def _batch(
    *,
    provider: str = "slack",
    mode: str = "single",
    hide_names: bool = False,
    webhook_version: int = 1,
    items: list[dict] | None = None,
) -> dict:
    if items is None:
        items = [
            {
                "id": str(uuid4()),
                "event_id": str(uuid4()),
                "event_type": "workspace.scan_blocked",
                "payload_data": {
                    "repository_id": REPO_ID,
                    "repository": "northwind/payments-api",
                    "number": 214,
                },
                "occurred_at": datetime.now(UTC).isoformat(),
                "attempts": 1,
                "max_attempts": 6,
                "is_announcement": False,
            }
        ]
    return {
        "channel": {
            "id": CH_ID,
            "workspace_id": WS_ID,
            "provider": provider,
            "label": "eng-alerts",
            "hide_names": hide_names,
            "webhook_version": webhook_version,
        },
        "mode": mode,
        "lease_token": "lease-token-1",
        "delivery_group_id": "group-1",
        "items": items,
    }


def _mock_transport(status_code: int, body: str = "ok", headers: dict[str, str] | None = None):
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status_code, text=body, headers=headers or {})

    return httpx.MockTransport(handler), seen


class FakeDeliveryStore:
    def __init__(self, batches: list[dict] | None = None, secret_url: str | None = SLACK_URL):
        self.batches = list(batches or [])
        self.secret_url = secret_url
        self.finished: list[dict] = []
        self.cancelled: list[dict] = []
        self.claims: list[int] = []
        self.owner_notices: list[dict] = []

    def claim(self, admin, lease_seconds: int) -> dict | None:
        self.claims.append(lease_seconds)
        return self.batches.pop(0) if self.batches else None

    def finish(self, admin, **kwargs) -> dict:
        self.finished.append(kwargs)
        became_broken = kwargs.get("outcome") == "permanent_failure"
        return {"result": "ok", "became_broken": became_broken}

    def cancel_items(self, admin, delivery_ids: list[str], lease_token: str, reason: str) -> None:
        self.cancelled.append({"ids": delivery_ids, "lease_token": lease_token, "reason": reason})

    def get_delivery_target(self, admin, channel_id: str, webhook_version: int) -> dict | None:
        if self.secret_url is None:
            return None
        return {
            "id": channel_id,
            "status": "active",
            "paused": False,
            "webhook_version": webhook_version,
            "hide_names": False,
            "enabled_events": [
                "workspace.scan_blocked",
                "workspace.scan_review_assigned",
                "workspace.scan_review_overdue",
                "workspace.policy_published",
                "workspace.policy_changed",
                "workspace.policy_deactivated",
                "workspace.policy_ending_soon",
                "workspace.policy_waiting_approval",
                "workspace.github_connection_lost",
                "app.announcement",
            ],
            "webhook_url_ciphertext": notification_channels.encrypt_webhook_url(self.secret_url),
        }


def _patch_store(monkeypatch, store: FakeDeliveryStore):
    monkeypatch.setattr(channel_delivery, "get_admin_client", lambda: object())
    monkeypatch.setattr(repo, "claim_batch", store.claim)
    monkeypatch.setattr(repo, "finish_batch", store.finish)
    monkeypatch.setattr(repo, "cancel_items", store.cancel_items)
    monkeypatch.setattr(repo, "get_delivery_target", store.get_delivery_target)
    monkeypatch.setattr(
        channel_delivery,
        "_validate_item",
        lambda admin, item: (True, None),
    )
    monkeypatch.setattr(
        channel_delivery,
        "_notify_channel_broken",
        lambda admin, channel, reason: store.owner_notices.append(
            {"channel": channel, "reason": reason}
        ),
    )


def test_empty_queue_returns_false(monkeypatch):
    store = FakeDeliveryStore(batches=[])
    _patch_store(monkeypatch, store)
    transport, seen = _mock_transport(200)

    assert channel_delivery.deliver_next(transport=transport) is False
    assert seen == []
    assert store.finished == []
    assert store.claims == [channel_delivery.LEASE_SECONDS]


def test_delivers_single_slack_message_and_records_sent(monkeypatch):
    store = FakeDeliveryStore(batches=[_batch(provider="slack")])
    _patch_store(monkeypatch, store)
    transport, seen = _mock_transport(200, "ok")

    assert channel_delivery.deliver_next(transport=transport) is True
    assert len(seen) == 1
    assert str(seen[0].url) == SLACK_URL
    body = seen[0].content.decode("utf-8")
    assert "northwind/payments-api" in body
    assert "#214" in body
    assert len(store.finished) == 1
    assert store.finished[0]["outcome"] == "sent"
    assert store.finished[0].get("error_code") is None
    assert store.owner_notices == []


def test_hide_names_redacts_single_group_summary_and_announcement():
    items = [
        {
            "event_type": "workspace.scan_blocked",
            "payload_data": {"repository": "secret-org/secret-repo", "number": 42},
        },
        {
            "event_type": "workspace.policy_published",
            "payload_data": {"actor": "Priya Shah", "policy": "Zero Trust Policy"},
        },
    ]

    for provider in ("slack", "discord"):
        single = webhook_payloads.format_event_batch_payload(
            provider, "single", "workspace.scan_blocked", items[:1], hide_names=True
        )
        text = single["text"] if provider == "slack" else single["content"]
        assert "secret-org/secret-repo" not in text
        assert "42" not in text

        grouped = webhook_payloads.format_event_batch_payload(
            provider,
            "group",
            "workspace.scan_blocked",
            items[:1] * 7,
            hide_names=True,
        )
        gtext = grouped["text"] if provider == "slack" else grouped["content"]
        assert "secret-org/secret-repo" not in gtext
        assert "7" in gtext

        summary = webhook_payloads.format_event_batch_payload(
            provider, "summary", None, items, hide_names=True
        )
        stext = summary["text"] if provider == "slack" else summary["content"]
        assert "secret-org/secret-repo" not in stext
        assert "Priya Shah" not in stext
        assert "Zero Trust Policy" not in stext

        ann = webhook_payloads.format_announcement_payload(
            provider,
            level="important",
            author_name="Maya Chen",
            headline="Maintenance on Saturday <!here> @everyone",
            details="Zentra will be read-only <@123456>.",
            hide_names=True,
        )
        atext = ann["text"] if provider == "slack" else ann["content"]
        assert "Maya Chen" not in atext
        assert "Important announcement" in atext
        assert "Maintenance on Saturday" in atext
        if provider == "slack":
            assert "<!here>" not in atext
            assert "&lt;!here&gt;" in atext
        else:
            assert ann["allowed_mentions"] == {"parse": []}
            assert "@everyone" not in atext
            assert "<@123456>" not in atext


def test_group_caps_at_five_lines_with_and_n_more():
    items = [
        {
            "event_type": "workspace.scan_blocked",
            "payload_data": {"repository": f"northwind/svc-{i}", "number": 100 + i},
        }
        for i in range(9)
    ]
    payload = webhook_payloads.format_event_batch_payload(
        "slack", "group", "workspace.scan_blocked", items, hide_names=False
    )
    lines = payload["text"].splitlines()
    assert lines[0] == "9 pull requests were blocked by scans:"
    assert "svc-0" in payload["text"]
    assert "svc-4" in payload["text"]
    assert "svc-5" not in payload["text"]
    assert lines[-1] == "and 4 more"


def test_summary_groups_overflow_events_and_clamps_discord_length():
    items = [
        {
            "event_type": "workspace.scan_blocked",
            "payload_data": {"repository": f"northwind/very-long-service-{i}", "number": i},
        }
        for i in range(4)
    ] + [
        {
            "event_type": "workspace.policy_published",
            "payload_data": {"actor": "Priya Shah", "policy": "A" * 200},
        }
        for _ in range(3)
    ]
    payload = webhook_payloads.format_event_batch_payload(
        "discord", "summary", None, items, hide_names=False
    )
    assert payload["allowed_mentions"] == {"parse": []}
    assert "7 updates" in payload["content"]
    assert len(payload["content"]) <= 1900


@pytest.mark.parametrize("attempts,expected", [(1, 60), (2, 300), (3, 900), (4, 1800), (5, 3600)])
def test_retry_backoff_follows_1_5_15_30_60_minutes(monkeypatch, attempts, expected):
    store = FakeDeliveryStore(
        batches=[
            _batch(
                items=[
                    {
                        "id": str(uuid4()),
                        "event_id": str(uuid4()),
                        "event_type": "workspace.scan_blocked",
                        "payload_data": {"repository": "northwind/api", "number": 1},
                        "occurred_at": datetime.now(UTC).isoformat(),
                        "attempts": attempts,
                        "max_attempts": 6,
                        "is_announcement": False,
                    }
                ]
            )
        ]
    )
    _patch_store(monkeypatch, store)
    transport, _ = _mock_transport(503, "unavailable")

    assert channel_delivery.deliver_next(transport=transport) is True
    done = store.finished[0]
    assert done["outcome"] == "retry"
    assert done["error_code"] == "provider_unavailable"
    assert expected * 0.8 <= done["delay_seconds"] <= expected * 1.2


def test_webhook_destination_parses_retry_after_for_slack_and_discord():
    slack_target = validate_webhook_url("slack", SLACK_URL)
    slack_transport, _ = _mock_transport(429, "rate_limited", headers={"Retry-After": "42"})
    slack_res = send_webhook_json(slack_target, {"text": "hi"}, transport=slack_transport)
    assert slack_res.ok is False
    assert slack_res.error_code == "rate_limited"
    assert slack_res.retry_after_seconds == 42.0

    discord_target = validate_webhook_url("discord", DISCORD_URL)
    discord_transport, _ = _mock_transport(
        429, '{"message":"You are being rate limited.","retry_after": 12.5}'
    )
    discord_res = send_webhook_json(
        discord_target,
        {"content": "hi", "allowed_mentions": {"parse": []}},
        transport=discord_transport,
    )
    assert discord_res.ok is False
    assert discord_res.error_code == "rate_limited"
    assert discord_res.retry_after_seconds == 12.5


@pytest.mark.parametrize(
    ("provider", "url", "status_code", "body"),
    [
        ("slack", SLACK_URL, 404, "no_service"),
        ("slack", SLACK_URL, 410, "channel_is_archived"),
        ("discord", DISCORD_URL, 404, '{"code": 10015, "message": "Unknown Webhook"}'),
        ("discord", DISCORD_URL, 410, ""),
    ],
)
def test_permanent_failure_marks_channel_broken_and_notifies_owner(
    monkeypatch, provider, url, status_code, body
):
    store = FakeDeliveryStore(batches=[_batch(provider=provider)], secret_url=url)
    _patch_store(monkeypatch, store)
    transport, _ = _mock_transport(status_code, body)

    assert channel_delivery.deliver_next(transport=transport) is True
    done = store.finished[0]
    assert done["outcome"] == "permanent_failure"
    assert len(done["error_detail"]) <= 160
    assert url not in done["error_detail"]
    assert len(store.owner_notices) == 1
    assert store.owner_notices[0]["channel"]["id"] == CH_ID


def test_unreadable_secret_marks_channel_broken_without_sending_http(monkeypatch):
    store = FakeDeliveryStore(batches=[_batch(provider="slack")], secret_url=None)
    _patch_store(monkeypatch, store)
    monkeypatch.setattr(
        repo,
        "get_delivery_target",
        lambda admin, ch_id, webhook_version: {
            "id": ch_id,
            "status": "active",
            "paused": False,
            "webhook_version": webhook_version,
            "hide_names": False,
            "enabled_events": ["workspace.scan_blocked"],
            "webhook_url_ciphertext": "corrupted-ciphertext",
        },
    )
    transport, seen = _mock_transport(200)

    assert channel_delivery.deliver_next(transport=transport) is True
    assert seen == []
    assert store.finished[0]["outcome"] == "permanent_failure"
    assert store.finished[0]["error_code"] == "encryption_key_changed"
    assert len(store.owner_notices) == 1


def test_webhook_version_rotation_or_pause_after_claim_cancels_without_sending(monkeypatch):
    store = FakeDeliveryStore(batches=[_batch(provider="slack", webhook_version=1)])
    _patch_store(monkeypatch, store)
    # Secret lookup returns None when the claimed webhook_version no longer matches.
    monkeypatch.setattr(repo, "get_delivery_target", lambda admin, ch_id, ver: None)
    transport, seen = _mock_transport(200)

    assert channel_delivery.deliver_next(transport=transport) is True
    assert seen == []
    assert store.finished[0]["outcome"] == "cancelled"
    assert store.finished[0]["error_code"] == "channel_disabled"


def test_uses_current_hide_names_and_enabled_events_from_target_lookup(monkeypatch):
    store = FakeDeliveryStore(batches=[_batch(provider="slack", hide_names=False)])
    _patch_store(monkeypatch, store)
    monkeypatch.setattr(
        repo,
        "get_delivery_target",
        lambda admin, ch_id, ver: {
            "id": ch_id,
            "status": "active",
            "paused": False,
            "webhook_version": ver,
            "hide_names": True,
            "enabled_events": ["workspace.scan_blocked"],
            "webhook_url_ciphertext": notification_channels.encrypt_webhook_url(SLACK_URL),
        },
    )
    transport, seen = _mock_transport(200, "ok")

    assert channel_delivery.deliver_next(transport=transport) is True
    assert len(seen) == 1
    body = seen[0].content.decode("utf-8")
    assert "northwind/payments-api" not in body
    assert "#214" not in body


def test_superseded_announcement_version_is_cancelled_and_valid_row_is_reused(monkeypatch):
    now = datetime.now(UTC)
    v1_item = {
        "id": "d-ann-1",
        "event_id": "e-ann-1",
        "event_type": "app.announcement",
        "payload_data": {
            "announcement_id": ANN_ID,
            "announcement_version": 1,
            "level": "important",
        },
        "occurred_at": now.isoformat(),
        "attempts": 1,
        "max_attempts": 6,
        "is_announcement": True,
    }
    v2_item = {
        **v1_item,
        "id": "d-ann-2",
        "event_id": "e-ann-2",
        "payload_data": {
            "announcement_id": ANN_ID,
            "announcement_version": 2,
            "level": "important",
        },
    }
    active_v2 = {
        "id": ANN_ID,
        "level": "important",
        "headline": "Updated headline",
        "details": "Updated details",
        "starts_at": (now - timedelta(minutes=5)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 2,
        "created_by_name": "Maya Chen",
    }
    reads = []

    def fake_get_active(admin, ann_id):
        reads.append(ann_id)
        return active_v2

    store = FakeDeliveryStore(batches=[_batch(items=[v1_item]), _batch(items=[v2_item])])
    monkeypatch.setattr(channel_delivery, "get_admin_client", lambda: object())
    monkeypatch.setattr(repo, "claim_batch", store.claim)
    monkeypatch.setattr(repo, "finish_batch", store.finish)
    monkeypatch.setattr(repo, "cancel_items", store.cancel_items)
    monkeypatch.setattr(repo, "get_delivery_target", store.get_delivery_target)
    monkeypatch.setattr(repo, "get_active_announcement", fake_get_active)

    transport, seen = _mock_transport(200, "ok")
    assert channel_delivery.deliver_next(transport=transport) is True
    assert seen == []
    assert store.finished[0]["outcome"] == "cancelled"

    reads.clear()
    assert channel_delivery.deliver_next(transport=transport) is True
    assert len(seen) == 1
    assert "Updated headline" in seen[0].content.decode("utf-8")
    # Validated row was reused directly without a second DB read.
    assert reads == [ANN_ID]


def test_pre_send_recheck_cancels_stale_items_and_sends_remaining(monkeypatch):
    stale_item = {
        "id": "d-stale",
        "event_id": "e-stale",
        "event_type": "workspace.scan_review_overdue",
        "payload_data": {"review_id": "r-1", "repository": "northwind/api", "number": 1},
        "occurred_at": datetime.now(UTC).isoformat(),
        "attempts": 1,
        "max_attempts": 6,
        "is_announcement": False,
    }
    fresh_item = {
        "id": "d-fresh",
        "event_id": "e-fresh",
        "event_type": "workspace.scan_review_overdue",
        "payload_data": {"review_id": "r-2", "repository": "northwind/web", "number": 2},
        "occurred_at": datetime.now(UTC).isoformat(),
        "attempts": 1,
        "max_attempts": 6,
        "is_announcement": False,
    }
    store = FakeDeliveryStore(batches=[_batch(mode="group", items=[stale_item, fresh_item])])
    _patch_store(monkeypatch, store)
    monkeypatch.setattr(
        channel_delivery,
        "_validate_item",
        lambda admin, item: (item["id"] == "d-fresh", None),
    )
    transport, seen = _mock_transport(200, "ok")

    assert channel_delivery.deliver_next(transport=transport) is True
    assert store.cancelled == [
        {"ids": ["d-stale"], "lease_token": "lease-token-1", "reason": "no_longer_relevant"}
    ]
    assert len(seen) == 1
    body = seen[0].content.decode("utf-8")
    assert "northwind/web" in body
    assert "northwind/api" not in body
    assert store.finished[0]["delivery_ids"] == ["d-fresh"]
    assert store.finished[0]["outcome"] == "sent"


def test_pre_send_recheck_skips_http_when_all_items_cancelled(monkeypatch):
    store = FakeDeliveryStore(batches=[_batch()])
    _patch_store(monkeypatch, store)
    monkeypatch.setattr(channel_delivery, "_validate_item", lambda admin, item: (False, None))
    transport, seen = _mock_transport(200, "ok")

    assert channel_delivery.deliver_next(transport=transport) is True
    assert seen == []
    assert store.finished[0]["outcome"] == "cancelled"


def test_logs_and_errors_never_leak_webhook_url_or_token(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(channel_delivery.logger, "propagate", True)
    store = FakeDeliveryStore(batches=[_batch(provider="slack")], secret_url=SLACK_URL)
    _patch_store(monkeypatch, store)

    def exploding_transport(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"failed posting to {SLACK_URL}")

    assert channel_delivery.deliver_next(transport=httpx.MockTransport(exploding_transport)) is True
    assert SLACK_URL not in caplog.text
    assert SLACK_TOKEN not in caplog.text
    assert SLACK_URL not in (store.finished[0]["error_detail"] or "")
    assert SLACK_TOKEN not in (store.finished[0]["error_detail"] or "")


def test_scheduled_announcements_dispatch_bell_and_channel_event_idempotently(monkeypatch):
    now = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)
    platform_ann = {
        "id": ANN_ID,
        "workspace_id": None,
        "level": "important",
        "headline": "Planned maintenance tonight",
        "details": "Short read-only window.",
        "link_url": None,
        "starts_at": (now - timedelta(minutes=1)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 1,
        "created_by": OWNER_ID,
        "created_by_name": "Maya Chen",
    }
    workspace_ann = {
        **platform_ann,
        "id": "00000000-0000-0000-0000-000000000071",
        "workspace_id": WS_ID,
    }
    completed: set[tuple[str, int]] = set()
    released: list[tuple[str, int, str]] = []
    bell_calls: list[str] = []

    monkeypatch.setattr(deliver_notifications, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        repo,
        "list_due_announcements",
        lambda admin, now_iso, limit=100: [platform_ann, workspace_ann],
    )

    def fake_claim(admin, ann_id, version, lease_seconds=300):
        if (ann_id, version) in completed:
            return None
        row = platform_ann if ann_id == platform_ann["id"] else workspace_ann
        return {
            "lease_token": f"lease-{ann_id}-v{version}",
            "announcement": {**row, "headline": f"Live {row['headline']}"},
            "now": now.isoformat(),
        }

    def fake_complete(admin, ann_id, version, lease_token):
        completed.add((ann_id, version))
        return True

    def fake_release(admin, ann_id, version, lease_token):
        released.append((ann_id, version, lease_token))

    seen_headlines: list[str] = []
    monkeypatch.setattr(repo, "claim_announcement_dispatch", fake_claim)
    monkeypatch.setattr(repo, "complete_announcement_dispatch", fake_complete)
    monkeypatch.setattr(repo, "release_announcement_dispatch", fake_release)
    monkeypatch.setattr(
        deliver_notifications.announcements,
        "_notify_announcement",
        lambda row, actor_id, now=None, raise_on_error=False: (
            seen_headlines.append(row["headline"]) or bell_calls.append(row["id"]) or 5
        ),
    )

    first = deliver_notifications.dispatch_due_announcements(now=now)
    second = deliver_notifications.dispatch_due_announcements(now=now)
    assert first == 2
    assert second == 0
    assert bell_calls == [platform_ann["id"], workspace_ann["id"]]
    # Dispatches from the live announcement row returned by claim, not the stale list snapshot.
    assert seen_headlines == [
        f"Live {platform_ann['headline']}",
        f"Live {workspace_ann['headline']}",
    ]
    assert released == []


def test_scheduled_announcement_releases_lease_on_failure_for_retry(monkeypatch):
    now = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)
    platform_ann = {
        "id": ANN_ID,
        "workspace_id": None,
        "level": "normal",
        "headline": "Retry me",
        "details": "",
        "starts_at": (now - timedelta(minutes=1)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 1,
        "created_by": OWNER_ID,
        "created_by_name": "Maya Chen",
    }
    completed: list[tuple[str, int]] = []
    released: list[tuple[str, int, str]] = []
    attempts = 0

    def fake_notify(row, actor_id, now=None, raise_on_error=False):
        nonlocal attempts
        attempts += 1
        assert raise_on_error is True
        if attempts == 1:
            raise RuntimeError("transient db error")
        return 0  # legitimate zero recipients still completes

    monkeypatch.setattr(deliver_notifications, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        repo, "list_due_announcements", lambda admin, now_iso, limit=100: [platform_ann]
    )
    monkeypatch.setattr(
        repo,
        "claim_announcement_dispatch",
        lambda admin, aid, ver, lease_seconds=300: {
            "lease_token": "tok-1",
            "announcement": platform_ann,
            "now": now.isoformat(),
        },
    )
    monkeypatch.setattr(
        repo,
        "complete_announcement_dispatch",
        lambda admin, aid, ver, tok: completed.append((aid, ver)) or True,
    )
    monkeypatch.setattr(
        repo,
        "release_announcement_dispatch",
        lambda admin, aid, ver, tok: released.append((aid, ver, tok)),
    )
    monkeypatch.setattr(deliver_notifications.announcements, "_notify_announcement", fake_notify)

    assert deliver_notifications.dispatch_due_announcements(now=now) == 0
    assert released == [(ANN_ID, 1, "tok-1")]
    assert completed == []

    assert deliver_notifications.dispatch_due_announcements(now=now) == 1
    assert completed == [(ANN_ID, 1)]


def test_scheduled_announcement_skips_rescheduled_or_deleted_row_at_claim(monkeypatch):
    now = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)
    stale_ann = {
        "id": ANN_ID,
        "workspace_id": None,
        "level": "normal",
        "headline": "Rescheduled",
        "details": "",
        "starts_at": (now - timedelta(minutes=1)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 1,
        "created_by": OWNER_ID,
        "created_by_name": "Maya Chen",
    }
    bell_calls: list[str] = []
    monkeypatch.setattr(deliver_notifications, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        repo, "list_due_announcements", lambda admin, now_iso, limit=100: [stale_ann]
    )
    # Claim returns None when the row was rescheduled, ended, deleted, or bumped to a new version.
    monkeypatch.setattr(
        repo, "claim_announcement_dispatch", lambda admin, aid, ver, lease_seconds=300: None
    )
    monkeypatch.setattr(
        deliver_notifications.announcements,
        "_notify_announcement",
        lambda row, actor_id, now=None, raise_on_error=False: bell_calls.append(row["id"]) or 1,
    )

    assert deliver_notifications.dispatch_due_announcements(now=now) == 0
    assert bell_calls == []


def test_scan_review_reminders_notifies_overdue_open_reviews_once(monkeypatch):
    now = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)
    reviews = [
        {"id": REVIEW_ID},
        {"id": "00000000-0000-0000-0000-000000000041"},
    ]
    claimed_ids: list[str] = []

    monkeypatch.setattr(scan_review_reminders, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        repo,
        "list_overdue_reviews",
        lambda admin, cutoff_iso, limit=200: reviews,
    )

    def fake_atomic_claim(admin, review_id: str) -> str | None:
        claimed_ids.append(review_id)
        # Second review already claimed or no longer eligible.
        return "ev-1" if review_id == REVIEW_ID else None

    monkeypatch.setattr(repo, "claim_overdue_review_reminder", fake_atomic_claim)

    count = scan_review_reminders.send_reminders(now=now)
    assert count == 1
    assert claimed_ids == [REVIEW_ID, "00000000-0000-0000-0000-000000000041"]


def test_jobs_are_registered_on_runner():
    by_name = {job.name: job for job in runner.JOBS}
    assert "deliver_notifications" in by_name
    assert by_name["deliver_notifications"].hour is None
    assert by_name["deliver_notifications"].minute is None
    assert "scan_review_reminders" in by_name
    assert by_name["scan_review_reminders"].hour is None
    assert by_name["scan_review_reminders"].minute == 0


def test_retry_after_and_24h_outage_notify_owner(monkeypatch):
    store = FakeDeliveryStore(batches=[_batch(provider="slack")])
    _patch_store(monkeypatch, store)
    monkeypatch.setattr(
        repo,
        "finish_batch",
        lambda admin, **kwargs: (
            store.finished.append(kwargs) or {"result": "failed", "became_broken": True}
        ),
    )
    transport, _ = _mock_transport(429, "rate_limited", headers={"Retry-After": "95"})

    assert channel_delivery.deliver_next(transport=transport) is True
    assert store.finished[0]["outcome"] == "retry"
    assert store.finished[0]["retry_after_seconds"] == 95
    assert store.finished[0]["delay_seconds"] >= 95
    assert len(store.owner_notices) == 1
    assert "24 hours" in store.owner_notices[0]["reason"]


def test_deliver_notifications_run_once_orchestrates_full_cycle(monkeypatch):
    steps: list[str] = []
    deliver_calls = [True, True, False]

    monkeypatch.setattr(deliver_notifications, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        deliver_notifications,
        "dispatch_due_announcements",
        lambda now=None: steps.append("announcements") or 1,
    )
    monkeypatch.setattr(
        repo,
        "enqueue_deliveries",
        lambda admin, limit=200: steps.append("enqueue") or 3,
    )
    monkeypatch.setattr(
        channel_delivery,
        "deliver_next",
        lambda: steps.append("deliver") or deliver_calls.pop(0),
    )
    monkeypatch.setattr(repo, "purge", lambda admin: steps.append("purge"))

    summary = deliver_notifications.run_once()
    assert summary == {"announcements": 1, "enqueued": 3, "batches": 2}
    assert steps == ["announcements", "enqueue", "deliver", "deliver", "deliver", "purge"]


def test_platform_announcement_notify_records_neutral_event(monkeypatch):
    from policydesk_api.services import announcements

    now = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)
    row = {
        "id": ANN_ID,
        "workspace_id": None,
        "level": "important",
        "headline": "Planned maintenance",
        "details": "Short read-only window.",
        "starts_at": (now - timedelta(minutes=5)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 2,
        "created_by_name": "Maya Chen",
    }
    recorded: list[dict] = []
    bell_event_ids: list[str | None] = []

    monkeypatch.setattr(announcements, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        announcements.repo,
        "list_platform_recipient_ids",
        lambda admin, after=None, limit=1000: [OWNER_ID],
    )
    monkeypatch.setattr(
        announcements.notifications,
        "record_event",
        lambda event_type, **kwargs: recorded.append({"type": event_type, **kwargs}) or "ev-ann",
    )
    monkeypatch.setattr(
        announcements.notifications,
        "notify_many",
        lambda users, event_type, data, **kwargs: (
            bell_event_ids.append(kwargs.get("event_id")) or len(users)
        ),
    )

    assert announcements._notify_announcement(row, actor_id=OWNER_ID, now=now) == 1
    assert len(recorded) == 1
    assert recorded[0]["type"] == "app.announcement"
    assert recorded[0]["workspace_id"] is None
    assert recorded[0]["dedupe_key"] == f"announcement:{ANN_ID}:2"
    assert recorded[0]["data"] == {
        "announcement_id": ANN_ID,
        "announcement_version": 2,
        "level": "important",
    }
    assert bell_event_ids == ["ev-ann"]


def test_policy_end_reminders_records_neutral_event(monkeypatch):
    from datetime import date

    from policydesk_api.jobs import policy_end_reminders

    recorded: list[dict] = []
    monkeypatch.setattr(policy_end_reminders, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        policy_end_reminders.policy_repo,
        "list_policies_ending_on",
        lambda admin, dates: [
            {
                "id": POLICY_ID,
                "workspace_id": WS_ID,
                "owner_id": None,
                "name": "Secrets in source code",
                "effective_until": "2027-01-10",
            }
        ],
    )
    monkeypatch.setattr(
        policy_end_reminders.notifications,
        "record_event",
        lambda event_type, **kwargs: recorded.append({"type": event_type, **kwargs}) or "ev-pol",
    )
    monkeypatch.setattr(
        policy_end_reminders.notifications,
        "notify_workspace",
        lambda *args, **kwargs: 1,
    )

    policy_end_reminders.send_reminders(today=date(2026, 12, 27))
    assert len(recorded) == 1
    assert recorded[0]["type"] == "workspace.policy_ending_soon"
    assert recorded[0]["workspace_id"] == WS_ID
    assert recorded[0]["dedupe_key"] == f"policy-end:{POLICY_ID}:2027-01-10:14"


def test_workspace_announcement_notify_records_event_only_when_channels_selected(monkeypatch):
    from policydesk_api.services import announcements

    now = datetime(2026, 12, 29, 10, 0, tzinfo=UTC)
    recorded: list[dict] = []
    bell_event_ids: list[str | None] = []

    monkeypatch.setattr(announcements, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        announcements.repo,
        "list_active_member_rows",
        lambda admin, ws_id: [{"user_id": OWNER_ID}],
    )
    monkeypatch.setattr(
        announcements.notifications,
        "record_event",
        lambda event_type, **kwargs: recorded.append({"type": event_type, **kwargs}) or "ev-ws-ann",
    )
    monkeypatch.setattr(
        announcements.notifications,
        "notify_many",
        lambda users, event_type, data, **kwargs: (
            bell_event_ids.append(kwargs.get("event_id")) or len(users)
        ),
    )

    base = {
        "id": ANN_ID,
        "workspace_id": WS_ID,
        "level": "normal",
        "headline": "Team sync",
        "details": "Short note.",
        "starts_at": (now - timedelta(minutes=5)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 1,
        "created_by_name": "Alex Morgan",
        "channel_ids": [],
    }

    assert announcements._notify_announcement(base, actor_id=OWNER_ID, now=now) == 1
    assert recorded == []
    assert bell_event_ids == [None]

    with_channels = {**base, "channel_ids": [CH_ID]}
    assert announcements._notify_announcement(with_channels, actor_id=OWNER_ID, now=now) == 1
    assert len(recorded) == 1
    assert recorded[0]["type"] == "workspace.announcement"
    assert recorded[0]["workspace_id"] == WS_ID
    assert recorded[0]["dedupe_key"] == f"announcement:{ANN_ID}:1"
    assert bell_event_ids == [None, "ev-ws-ann"]


def test_workspace_announcement_delivery_uses_workspace_scope_and_checks_selected_channels(
    monkeypatch,
):
    now = datetime.now(UTC)
    item = {
        "id": "d-ws-ann-1",
        "event_id": "e-ws-ann-1",
        "event_type": "workspace.announcement",
        "payload_data": {
            "announcement_id": ANN_ID,
            "announcement_version": 1,
            "level": "important",
        },
        "occurred_at": now.isoformat(),
        "attempts": 1,
        "max_attempts": 6,
        "is_announcement": True,
    }
    row = {
        "id": ANN_ID,
        "workspace_id": WS_ID,
        "channel_ids": [CH_ID],
        "level": "important",
        "headline": "Office closed Friday",
        "details": "See you Monday.",
        "starts_at": (now - timedelta(minutes=5)).isoformat(),
        "ends_at": (now + timedelta(hours=2)).isoformat(),
        "ended_at": None,
        "version": 1,
        "created_by_name": "Alex Morgan",
    }
    store = FakeDeliveryStore(batches=[_batch(items=[item])])
    monkeypatch.setattr(channel_delivery, "get_admin_client", lambda: object())
    monkeypatch.setattr(repo, "claim_batch", store.claim)
    monkeypatch.setattr(repo, "finish_batch", store.finish)
    monkeypatch.setattr(repo, "cancel_items", store.cancel_items)
    monkeypatch.setattr(repo, "get_delivery_target", store.get_delivery_target)
    monkeypatch.setattr(repo, "get_active_announcement", lambda admin, aid: row)

    transport, seen = _mock_transport(200, "ok")
    assert channel_delivery.deliver_next(transport=transport) is True
    assert len(seen) == 1
    body = seen[0].content.decode("utf-8")
    assert "Important announcement from Alex Morgan" in body
    assert "platform owner" not in body.lower()
    assert store.finished[0]["outcome"] == "sent"

    # If the channel is removed from channel_ids before send, cancel without HTTP.
    row["channel_ids"] = []
    store.batches.append(_batch(items=[item]))
    transport2, seen2 = _mock_transport(200, "ok")
    assert channel_delivery.deliver_next(transport=transport2) is True
    assert seen2 == []
    assert store.finished[-1]["outcome"] == "cancelled"

    # If the announcement belongs to a different workspace, cancel without HTTP.
    row["channel_ids"] = [CH_ID]
    row["workspace_id"] = str(uuid4())
    store.batches.append(_batch(items=[item]))
    transport3, seen3 = _mock_transport(200, "ok")
    assert channel_delivery.deliver_next(transport=transport3) is True
    assert seen3 == []
    assert store.finished[-1]["outcome"] == "cancelled"


def test_webhook_announcement_payload_falls_back_on_mixed_script_and_odd_commas():
    for bad_author in (
        "Аlex",
        "Μaya",
        "Maya, security, team",
        "Maya,, ops",
        ", Maya",
        "Maya，ops",
        "Alex\u200dMorgan",
    ):
        plat = webhook_payloads.format_announcement_payload(
            "slack",
            level="normal",
            author_name=bad_author,
            headline="Heads up",
            scope="platform",
        )
        assert plat["text"].splitlines()[0] == "Announcement from the platform owner"

        ws = webhook_payloads.format_announcement_payload(
            "slack",
            level="important",
            author_name=bad_author,
            headline="Heads up",
            scope="workspace",
        )
        assert ws["text"].splitlines()[0] == "Important announcement from your workspace owner"

    # Platform scope rejects even a single comma; workspace scope trims the suffix safely.
    plat_comma = webhook_payloads.format_announcement_payload(
        "slack",
        level="normal",
        author_name="Maya, security",
        headline="Heads up",
        scope="platform",
    )
    assert plat_comma["text"].splitlines()[0] == "Announcement from the platform owner"
    ws_comma = webhook_payloads.format_announcement_payload(
        "slack",
        level="important",
        author_name="Maya, security",
        headline="Heads up",
        scope="workspace",
    )
    assert ws_comma["text"].splitlines()[0] == "Important announcement from Maya"
