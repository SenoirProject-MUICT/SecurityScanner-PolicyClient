"""Unit tests for KAN-139 (B2) Slack and Discord webhook channels API."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import AuthenticatedUser, get_current_user
from policydesk_api.core.rate_limit import BoundedRateLimiter
from policydesk_api.main import app
from policydesk_api.services import notification_channels as service
from policydesk_api.services import webhook_payloads

SLACK_TOKEN = "abcdefghijklmnopqrstuvwx"
SLACK_TOKEN_2 = "zyxwvutsrqponmlkjihgfedc"
SLACK_URL = f"https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}"
SLACK_URL_2 = f"https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN_2}"
DISCORD_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-1234"
DISCORD_URL = f"https://discord.com/api/webhooks/123456789012345678/{DISCORD_TOKEN}"

WS_ID = "11111111-1111-1111-1111-111111111111"
OWNER_ID = "22222222-2222-2222-2222-222222222222"
ADMIN_ID = "33333333-3333-3333-3333-333333333333"
REVIEWER_ID = "44444444-4444-4444-4444-444444444444"
OUTSIDER_ID = "55555555-5555-5555-5555-555555555555"


@pytest.fixture
def fake_settings(monkeypatch):
    cfg = SimpleNamespace(
        notification_encryption_key="test-notification-key",
        join_code_encryption_key="test-join-code-key",
        supabase_service_role_key="test-service-role-key",
        app_base_url="https://zentra.example.com",
        rate_limit_max_tracked_keys=1000,
    )
    monkeypatch.setattr(service, "get_settings", lambda: cfg)
    monkeypatch.setattr(webhook_payloads, "get_settings", lambda: cfg)
    return cfg


def test_webhook_encryption_round_trip_and_key_rotation(monkeypatch, fake_settings):
    ciphertext = service.encrypt_webhook_url(SLACK_URL)
    assert SLACK_URL not in ciphertext
    assert "abcdefghijklmnopqrstuvwx" not in ciphertext
    assert service.decrypt_webhook_url(ciphertext) == SLACK_URL

    # Rotating to a new primary key while keeping the old key as join_code_encryption_key still decrypts.
    fake_settings.notification_encryption_key = "rotated-new-key"
    fake_settings.join_code_encryption_key = "test-notification-key"
    assert service.decrypt_webhook_url(ciphertext) == SLACK_URL

    # Changing all keys returns None cleanly without raising or logging the secret.
    fake_settings.notification_encryption_key = "completely-different"
    fake_settings.join_code_encryption_key = "other"
    fake_settings.supabase_service_role_key = "third"
    assert service.decrypt_webhook_url(ciphertext) is None


def test_test_token_is_bound_to_workspace_provider_and_url(fake_settings):
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    assert SLACK_URL not in token
    assert service.verify_test_token(token, WS_ID, "slack", SLACK_URL) is True
    assert service.verify_test_token(token, str(uuid4()), "slack", SLACK_URL) is False
    assert service.verify_test_token(token, WS_ID, "discord", SLACK_URL) is False
    assert service.verify_test_token(token, WS_ID, "slack", SLACK_URL_2) is False
    assert service.verify_test_token(token + "x", WS_ID, "slack", SLACK_URL) is False


def test_test_token_expires(monkeypatch, fake_settings):
    now = [1_700_000_000.0]
    monkeypatch.setattr(service, "_time", lambda: now[0])
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    assert service.verify_test_token(token, WS_ID, "slack", SLACK_URL) is True
    now[0] += service.TEST_TOKEN_TTL_SECONDS + 1
    assert service.verify_test_token(token, WS_ID, "slack", SLACK_URL) is False


def test_slack_test_payload_escapes_mentions_and_respects_hide_names(fake_settings):
    payload = webhook_payloads.build_test_payload(
        "slack",
        label="<!channel> <@U123> <https://evil|click> & alerts",
        workspace_name="Northwind <!here>",
        hide_names=False,
    )
    text = payload["text"]
    assert "Zentra" in text
    assert "<!channel>" not in text
    assert "<!here>" not in text
    assert "<@U123>" not in text
    assert "<https://evil|click>" not in text
    assert "&lt;!channel&gt;" in text
    assert "&amp; alerts" in text

    hidden = webhook_payloads.build_test_payload(
        "slack",
        label="secret-team-channel",
        workspace_name="Northwind Labs",
        hide_names=True,
    )
    assert "secret-team-channel" not in hidden["text"]
    assert "Northwind" not in hidden["text"]
    assert "Zentra" in hidden["text"]


def test_discord_test_payload_disables_all_mentions_and_respects_hide_names(fake_settings):
    payload = webhook_payloads.build_test_payload(
        "discord",
        label="@everyone @here #eng-alerts",
        workspace_name="Northwind",
        hide_names=False,
    )
    assert payload["allowed_mentions"] == {"parse": []}
    assert "@everyone" not in payload["content"]
    assert "@here" not in payload["content"]
    assert "Zentra" in payload["content"]

    hidden = webhook_payloads.build_test_payload(
        "discord",
        label="eng-alerts",
        workspace_name="Northwind",
        hide_names=True,
    )
    assert payload["allowed_mentions"] == {"parse": []}
    assert "eng-alerts" not in hidden["content"]
    assert "Northwind" not in hidden["content"]


def test_default_events_match_design_spec():
    assert len(service.DEFAULT_ENABLED_EVENTS) == 8
    assert "workspace.policy_changed" not in service.DEFAULT_ENABLED_EVENTS
    assert "workspace.policy_waiting_approval" not in service.DEFAULT_ENABLED_EVENTS
    assert "workspace.policy_changed" in service.ALL_CHANNEL_EVENTS
    assert "workspace.policy_waiting_approval" in service.ALL_CHANNEL_EVENTS
    assert len(service.ALL_CHANNEL_EVENTS) == 10


def test_event_message_respects_hide_names_and_never_pings():
    slack_msg = webhook_payloads.format_event_payload(
        "slack",
        "workspace.scan_blocked",
        {
            "repository": "northwind/payments-api",
            "number": 214,
            "policy": "Secrets in source code",
            "actor": "Priya Shah <!channel>",
            "pr_title": "SECRET BUG TITLE SHOULD NEVER APPEAR",
            "email": "priya@example.com",
        },
        hide_names=True,
    )
    assert "northwind/payments-api" not in slack_msg["text"]
    assert "Secrets in source code" not in slack_msg["text"]
    assert "Priya Shah" not in slack_msg["text"]
    assert "SECRET BUG TITLE" not in slack_msg["text"]
    assert "priya@example.com" not in slack_msg["text"]
    assert "<!channel>" not in slack_msg["text"]

    discord_msg = webhook_payloads.format_event_payload(
        "discord",
        "workspace.policy_published",
        {"policy": "Secrets in source code", "actor": "@everyone Priya"},
        hide_names=False,
    )
    assert discord_msg["allowed_mentions"] == {"parse": []}
    assert "@everyone" not in discord_msg["content"]
    assert "Secrets in source code" in discord_msg["content"]


class _MemoryStore:
    def __init__(self):
        self.channels: dict[str, dict] = {}
        self.secrets: dict[str, dict] = {}
        self.memberships: dict[tuple[str, str], dict] = {
            (WS_ID, OWNER_ID): {"role": "owner", "status": "active"},
            (WS_ID, ADMIN_ID): {"role": "security_admin", "status": "active"},
            (WS_ID, REVIEWER_ID): {"role": "reviewer", "status": "active"},
        }
        self.workspaces: dict[str, dict] = {WS_ID: {"id": WS_ID, "name": "Northwind"}}
        self.audit_events: list[dict] = []


@pytest.fixture
def env(monkeypatch, fake_settings):
    store = _MemoryStore()
    limiter = BoundedRateLimiter(window_seconds=600, max_tracked_keys=1000)
    monkeypatch.setattr(service, "get_channel_test_limiter", lambda: limiter)
    monkeypatch.setattr("policydesk_api.core.rate_limit.get_channel_test_limiter", lambda: limiter)

    def _get_membership(client, workspace_id, user_id):
        return store.memberships.get((workspace_id, user_id))

    monkeypatch.setattr("policydesk_api.core.permissions.get_membership_row", _get_membership)

    def _list_channels(client, workspace_id):
        rows = [r for r in store.channels.values() if r["workspace_id"] == workspace_id]
        return sorted(rows, key=lambda r: (r["created_at"], r["id"]))

    def _get_channel(client, workspace_id, channel_id):
        row = store.channels.get(channel_id)
        if row and row["workspace_id"] == workspace_id:
            return dict(row)
        return None

    def _get_workspace_name(client, workspace_id):
        ws = store.workspaces.get(workspace_id)
        return ws["name"] if ws else None

    def _get_secret(admin, channel_id):
        return store.secrets.get(channel_id)

    def _create_channel(admin, **kwargs):
        ws_channels = [
            r for r in store.channels.values() if r["workspace_id"] == kwargs["workspace_id"]
        ]
        if len(ws_channels) >= service.MAX_CHANNELS_PER_WORKSPACE:
            raise service.ChannelLimitError()
        now = datetime.now(UTC).isoformat()
        cid = str(uuid4())
        row = {
            "id": cid,
            "workspace_id": kwargs["workspace_id"],
            "provider": kwargs["provider"],
            "label": kwargs["label"],
            "webhook_hint": kwargs["webhook_hint"],
            "status": "active",
            "paused": False,
            "hide_names": kwargs["hide_names"],
            "enabled_events": list(kwargs["enabled_events"]),
            "last_test_at": kwargs["last_test_at"],
            "last_test_status": "sent",
            "last_test_error": None,
            "last_delivery_at": None,
            "last_delivery_status": None,
            "last_delivery_error": None,
            "broken_reason": None,
            "broken_at": None,
            "webhook_version": 1,
            "revision": 1,
            "created_by": kwargs["actor_id"],
            "updated_by": kwargs["actor_id"],
            "created_at": now,
            "updated_at": now,
        }
        store.channels[cid] = row
        store.secrets[cid] = {
            "channel_id": cid,
            "webhook_url_ciphertext": kwargs["webhook_url_ciphertext"],
            "key_version": kwargs["key_version"],
            "secret_rotated_at": now,
        }
        store.audit_events.append({"action": "channel.connected", "channel_id": cid})
        return dict(row)

    def _replace_webhook(admin, **kwargs):
        row = store.channels.get(kwargs["channel_id"])
        if not row or row["workspace_id"] != kwargs["workspace_id"]:
            return {"result": "not_found"}
        expected = kwargs.get("expected_revision")
        if expected is not None and row["revision"] != expected:
            return {"result": "revision_conflict"}
        now = datetime.now(UTC).isoformat()
        row.update(
            {
                "webhook_hint": kwargs["webhook_hint"],
                "status": "active",
                "broken_reason": None,
                "broken_at": None,
                "last_test_at": kwargs["last_test_at"],
                "last_test_status": "sent",
                "last_test_error": None,
                "webhook_version": row["webhook_version"] + 1,
                "revision": row["revision"] + 1,
                "updated_by": kwargs["actor_id"],
                "updated_at": now,
            }
        )
        store.secrets[row["id"]] = {
            "channel_id": row["id"],
            "webhook_url_ciphertext": kwargs["webhook_url_ciphertext"],
            "key_version": kwargs["key_version"],
            "secret_rotated_at": now,
        }
        store.audit_events.append({"action": "channel.replaced", "channel_id": row["id"]})
        return {"result": "ok", "channel": dict(row)}

    def _update_channel(admin, workspace_id, channel_id, values, expected_revision=None):
        row = store.channels.get(channel_id)
        if not row or row["workspace_id"] != workspace_id:
            return None
        if expected_revision is not None and row["revision"] != expected_revision:
            raise service.RevisionConflictError()
        row.update(values)
        row["revision"] += 1
        row["updated_at"] = datetime.now(UTC).isoformat()
        return dict(row)

    def _update_status(admin, workspace_id, channel_id, values, *, webhook_version):
        row = store.channels.get(channel_id)
        if not row or row["workspace_id"] != workspace_id:
            return None
        if row["webhook_version"] != webhook_version:
            return None
        row.update(values)
        row["updated_at"] = datetime.now(UTC).isoformat()
        return dict(row)

    def _delete_channel(admin, workspace_id, channel_id):
        row = store.channels.get(channel_id)
        if not row or row["workspace_id"] != workspace_id:
            return False
        store.channels.pop(channel_id, None)
        store.secrets.pop(channel_id, None)
        store.audit_events.append({"action": "channel.disconnected", "channel_id": channel_id})
        return True

    fake_repo = SimpleNamespace(
        list_channels=_list_channels,
        get_channel=_get_channel,
        get_workspace_name=_get_workspace_name,
        get_secret=_get_secret,
        create_channel=_create_channel,
        replace_webhook=_replace_webhook,
        update_channel=_update_channel,
        update_status=_update_status,
        delete_channel=_delete_channel,
    )
    monkeypatch.setattr(service, "repo", fake_repo)
    monkeypatch.setattr(service, "get_admin_client", lambda: object())

    sent_requests: list[httpx.Request] = []
    next_response: list[httpx.Response] = [httpx.Response(200, text="ok")]

    def _transport_handler(request: httpx.Request) -> httpx.Response:
        sent_requests.append(request)
        if len(next_response) > 1:
            return next_response.pop(0)
        return next_response[0]

    monkeypatch.setattr(
        service,
        "_http_transport",
        lambda: httpx.MockTransport(_transport_handler),
    )

    current_user = {"id": OWNER_ID}

    def _fake_user():
        return AuthenticatedUser(
            id=current_user["id"],
            email="user@example.com",
            name="Test User",
            access_token="tok",
            supabase=object(),
        )

    app.dependency_overrides[get_current_user] = _fake_user
    try:
        with TestClient(app) as client:
            yield SimpleNamespace(
                client=client,
                store=store,
                user=current_user,
                sent=sent_requests,
                responses=next_response,
                limiter=limiter,
            )
    finally:
        app.dependency_overrides.clear()


BASE = f"/api/v1/workspaces/{WS_ID}/notification-channels"


def test_list_allows_active_members_and_blocks_outsiders(env):
    for uid, expected_manage in [(OWNER_ID, True), (ADMIN_ID, False), (REVIEWER_ID, False)]:
        env.user["id"] = uid
        resp = env.client.get(BASE)
        assert resp.status_code == 200
        assert resp.headers["cache-control"] == "no-store"
        body = resp.json()
        assert body["canManage"] is expected_manage
        assert body["limit"] == 10
        assert len(body["eventOptions"]) == 10

    env.user["id"] = OUTSIDER_ID
    assert env.client.get(BASE).status_code == 403


def test_mutating_endpoints_require_workspace_owner(env):
    for uid in (ADMIN_ID, REVIEWER_ID, OUTSIDER_ID):
        env.user["id"] = uid
        assert (
            env.client.post(
                f"{BASE}/test", json={"provider": "slack", "webhookUrl": SLACK_URL}
            ).status_code
            == 403
        )
        assert (
            env.client.post(
                BASE,
                json={
                    "provider": "slack",
                    "label": "alerts",
                    "webhookUrl": SLACK_URL,
                    "testToken": "abc",
                },
            ).status_code
            == 403
        )
        cid = str(uuid4())
        assert env.client.post(f"{BASE}/{cid}/test").status_code == 403
        assert env.client.patch(f"{BASE}/{cid}", json={"label": "new"}).status_code == 403
        assert env.client.post(f"{BASE}/{cid}/pause").status_code == 403
        assert env.client.post(f"{BASE}/{cid}/resume").status_code == 403
        assert (
            env.client.put(
                f"{BASE}/{cid}/webhook", json={"webhookUrl": SLACK_URL, "testToken": "abc"}
            ).status_code
            == 403
        )
        assert env.client.delete(f"{BASE}/{cid}").status_code == 403


def test_full_connect_test_pause_resume_update_replace_disconnect_flow(env, caplog):
    caplog.set_level(logging.INFO)
    env.user["id"] = OWNER_ID

    # 1. Test candidate webhook (nothing saved yet).
    test_resp = env.client.post(
        f"{BASE}/test",
        json={"provider": "slack", "label": "eng-alerts", "webhookUrl": SLACK_URL},
    )
    assert test_resp.status_code == 200
    tdata = test_resp.json()
    assert tdata["ok"] is True
    assert tdata["webhookHint"] == "uvwx"
    assert SLACK_URL not in test_resp.text
    assert "abcdefghijklmnopqrstuvwx" not in test_resp.text
    assert env.store.channels == {}
    token = tdata["testToken"]
    assert token

    # 2. Cannot create without matching testToken.
    bad_create = env.client.post(
        BASE,
        json={
            "provider": "slack",
            "label": "eng-alerts",
            "webhookUrl": SLACK_URL,
            "testToken": "wrong",
        },
    )
    assert bad_create.status_code == 409
    assert bad_create.json()["code"] == "successful_test_required"

    # 3. Create with valid testToken.
    create_resp = env.client.post(
        BASE,
        json={
            "provider": "slack",
            "label": "eng-alerts",
            "webhookUrl": SLACK_URL,
            "testToken": token,
            "hideNames": True,
        },
    )
    assert create_resp.status_code == 201
    ch = create_resp.json()
    cid = ch["id"]
    assert ch["provider"] == "slack"
    assert ch["label"] == "eng-alerts"
    assert ch["webhookHint"] == "uvwx"
    assert ch["hideNames"] is True
    assert ch["paused"] is False
    assert ch["status"] == "active"
    assert SLACK_URL not in create_resp.text
    assert "ciphertext" not in create_resp.text.lower()
    assert SLACK_URL not in env.store.secrets[cid]["webhook_url_ciphertext"]

    # 4. Update label, hideNames, enabledEvents; reject unknown event.
    assert (
        env.client.patch(f"{BASE}/{cid}", json={"enabledEvents": ["workspace.nope"]}).status_code
        == 422
    )
    upd = env.client.patch(
        f"{BASE}/{cid}",
        json={
            "label": "security-alerts",
            "hideNames": False,
            "enabledEvents": ["workspace.scan_blocked"],
        },
    )
    assert upd.status_code == 200
    assert upd.json()["label"] == "security-alerts"
    assert upd.json()["enabledEvents"] == ["workspace.scan_blocked"]

    # 5. Pause and resume (idempotent).
    p1 = env.client.post(f"{BASE}/{cid}/pause")
    assert p1.status_code == 200 and p1.json()["paused"] is True
    p2 = env.client.post(f"{BASE}/{cid}/pause")
    assert p2.status_code == 200 and p2.json()["paused"] is True
    r1 = env.client.post(f"{BASE}/{cid}/resume")
    assert r1.status_code == 200 and r1.json()["paused"] is False

    # 6. Replace requires testing the new URL first; old stays in use until tested.
    assert (
        env.client.put(
            f"{BASE}/{cid}/webhook",
            json={"webhookUrl": SLACK_URL_2, "testToken": token},
        ).status_code
        == 409
    )
    t2 = env.client.post(
        f"{BASE}/test",
        json={"provider": "slack", "webhookUrl": SLACK_URL_2},
    ).json()
    assert t2["ok"] is True
    rep = env.client.put(
        f"{BASE}/{cid}/webhook",
        json={"webhookUrl": SLACK_URL_2, "testToken": t2["testToken"]},
    )
    assert rep.status_code == 200
    assert rep.json()["webhookHint"] == "fedc"
    assert SLACK_URL_2 not in rep.text

    # 7. Disconnect deletes channel and secret.
    del_resp = env.client.delete(f"{BASE}/{cid}")
    assert del_resp.status_code == 204
    assert cid not in env.store.channels
    assert cid not in env.store.secrets

    # 8. Raw webhook URLs never appear in any log record.
    for record in caplog.records:
        msg = record.getMessage()
        assert SLACK_URL not in msg
        assert SLACK_URL_2 not in msg
        assert "abcdefghijklmnopqrstuvwx" not in msg
        assert "zyxwvutsrqponmlkjihgfedc" not in msg


def test_validation_error_never_echoes_raw_webhook_url(env):
    env.user["id"] = OWNER_ID
    secret_token = "MYSECRETTOKEN1234567890"
    secret_bad_url = f"http://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{secret_token}"
    resp = env.client.post(
        f"{BASE}/test",
        json={"provider": "slack", "webhookUrl": secret_bad_url},
    )
    assert resp.status_code == 422
    assert "MYSECRETTOKEN1234567890" not in resp.text
    assert secret_bad_url not in resp.text


def test_candidate_test_and_saved_test_are_rate_limited(env):
    env.user["id"] = OWNER_ID
    for _ in range(5):
        r = env.client.post(f"{BASE}/test", json={"provider": "slack", "webhookUrl": SLACK_URL})
        assert r.status_code == 200
    blocked = env.client.post(f"{BASE}/test", json={"provider": "slack", "webhookUrl": SLACK_URL})
    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) >= 1

    # Saved channel gets its own 5/10min bucket (up to workspace ceiling of 15/10min).
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL, "testToken": token},
    ).json()["id"]
    for _ in range(5):
        r = env.client.post(f"{BASE}/{cid}/test")
        assert r.status_code == 200
    blocked_saved = env.client.post(f"{BASE}/{cid}/test")
    assert blocked_saved.status_code == 429


def test_permanent_failure_marks_channel_broken_and_pause_preserves_it(env):
    env.user["id"] = OWNER_ID
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL, "testToken": token},
    ).json()["id"]

    env.responses[:] = [httpx.Response(410, text="channel_is_archived")]
    res = env.client.post(f"{BASE}/{cid}/test").json()
    assert res["ok"] is False
    assert res["permanent"] is True
    assert res["channel"]["status"] == "broken"
    assert res["channel"]["lastTestStatus"] == "failed"

    # Pausing and resuming does not hide the broken status.
    env.client.post(f"{BASE}/{cid}/pause")
    resumed = env.client.post(f"{BASE}/{cid}/resume").json()
    assert resumed["status"] == "broken"
    assert resumed["paused"] is False

    # A later successful test restores status to active.
    env.responses[:] = [httpx.Response(200, text="ok")]
    recovered = env.client.post(f"{BASE}/{cid}/test").json()
    assert recovered["ok"] is True
    assert recovered["channel"]["status"] == "active"
    assert recovered["channel"]["brokenReason"] is None


def test_channel_limit_of_ten_per_workspace(env):
    env.user["id"] = OWNER_ID
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    for i in range(10):
        resp = env.client.post(
            BASE,
            json={
                "provider": "slack",
                "label": f"ch-{i}",
                "webhookUrl": SLACK_URL,
                "testToken": token,
            },
        )
        assert resp.status_code == 201
    eleventh = env.client.post(
        BASE,
        json={"provider": "slack", "label": "ch-10", "webhookUrl": SLACK_URL, "testToken": token},
    )
    assert eleventh.status_code == 409
    assert eleventh.json()["code"] == "channel_limit_reached"


def test_unreadable_secret_reports_broken_channel_without_leaking(env, fake_settings):
    env.user["id"] = OWNER_ID
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL, "testToken": token},
    ).json()["id"]

    # Simulate encryption key change.
    env.store.secrets[cid]["webhook_url_ciphertext"] = (
        Fernet(Fernet.generate_key()).encrypt(b"x").decode()
    )

    listed = env.client.get(BASE).json()["items"][0]
    assert listed["status"] == "broken"
    assert listed["secretReadable"] is False

    tested = env.client.post(f"{BASE}/{cid}/test").json()
    assert tested["ok"] is False
    assert tested["errorCode"] == "encryption_key_changed"
    assert tested["channel"]["status"] == "broken"


def test_non_ascii_test_token_returns_false_and_409(env):
    env.user["id"] = OWNER_ID
    assert service.verify_test_token("abc.é", WS_ID, "slack", SLACK_URL) is False

    bad_create = env.client.post(
        BASE,
        json={
            "provider": "slack",
            "label": "alerts",
            "webhookUrl": SLACK_URL,
            "testToken": "abc.é",
        },
    )
    assert bad_create.status_code == 409
    assert bad_create.json()["code"] == "successful_test_required"


def test_pause_and_resume_map_concurrent_revision_conflict_to_409(env, monkeypatch):
    env.user["id"] = OWNER_ID
    token = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL, "testToken": token},
    ).json()["id"]

    def _conflict(*args, **kwargs):
        raise service.RevisionConflictError()

    monkeypatch.setattr(service.repo, "update_channel", _conflict)
    paused = env.client.post(f"{BASE}/{cid}/pause")
    assert paused.status_code == 409
    assert paused.json()["code"] == "revision_conflict"

    env.store.channels[cid]["paused"] = True
    resumed = env.client.post(f"{BASE}/{cid}/resume")
    assert resumed.status_code == 409
    assert resumed.json()["code"] == "revision_conflict"


def test_stale_saved_test_does_not_overwrite_replaced_webhook(env, monkeypatch):
    env.user["id"] = OWNER_ID
    token1 = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL, "testToken": token1},
    ).json()["id"]
    token2 = service.issue_test_token(WS_ID, "slack", SLACK_URL_2)

    def _replace_while_testing(request: httpx.Request) -> httpx.Response:
        # Simulate the owner replacing the webhook while the old test request is in flight.
        env.client.put(
            f"{BASE}/{cid}/webhook",
            json={"webhookUrl": SLACK_URL_2, "testToken": token2},
        )
        return httpx.Response(404, text="no_service")

    monkeypatch.setattr(
        service,
        "_http_transport",
        lambda: httpx.MockTransport(_replace_while_testing),
    )

    resp = env.client.post(f"{BASE}/{cid}/test")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert body["errorCode"] == "stale_test"
    assert body["channel"]["status"] == "active"
    assert body["channel"]["webhookHint"] == "fedc"
    assert env.store.channels[cid]["status"] == "active"
    assert env.store.channels[cid]["last_test_status"] == "sent"


def test_stale_unreadable_secret_test_does_not_overwrite_replaced_webhook(env, monkeypatch):
    env.user["id"] = OWNER_ID
    token1 = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL, "testToken": token1},
    ).json()["id"]
    token2 = service.issue_test_token(WS_ID, "slack", SLACK_URL_2)

    def _replace_before_secret_read(admin, channel_id):
        env.client.put(
            f"{BASE}/{cid}/webhook",
            json={"webhookUrl": SLACK_URL_2, "testToken": token2},
        )
        return {"webhook_url_ciphertext": Fernet(Fernet.generate_key()).encrypt(b"x").decode()}

    orig_get_secret = service.repo.get_secret
    first_call = [True]

    def _get_secret(admin, channel_id):
        if first_call[0]:
            first_call[0] = False
            return _replace_before_secret_read(admin, channel_id)
        return orig_get_secret(admin, channel_id)

    monkeypatch.setattr(service.repo, "get_secret", _get_secret)
    resp = env.client.post(f"{BASE}/{cid}/test")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert body["errorCode"] == "stale_test"
    assert body["channel"]["status"] == "active"
    assert env.store.channels[cid]["status"] == "active"


def test_saved_test_aborts_before_sending_if_channel_changed_during_secret_read(env, monkeypatch):
    env.user["id"] = OWNER_ID
    token1 = service.issue_test_token(WS_ID, "slack", SLACK_URL)
    cid = env.client.post(
        BASE,
        json={
            "provider": "slack",
            "label": "secret-team-channel",
            "webhookUrl": SLACK_URL,
            "testToken": token1,
            "hideNames": False,
        },
    ).json()["id"]
    token2 = service.issue_test_token(WS_ID, "slack", SLACK_URL_2)

    orig_get_secret = service.repo.get_secret
    first_call = [True]

    def _rotate_and_hide_during_secret_read(admin, channel_id):
        if first_call[0]:
            first_call[0] = False
            env.client.patch(f"{BASE}/{cid}", json={"hideNames": True})
            env.client.put(
                f"{BASE}/{cid}/webhook",
                json={"webhookUrl": SLACK_URL_2, "testToken": token2},
            )
        return orig_get_secret(admin, channel_id)

    monkeypatch.setattr(service.repo, "get_secret", _rotate_and_hide_during_secret_read)

    resp = env.client.post(f"{BASE}/{cid}/test")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert body["errorCode"] == "stale_test"
    assert env.sent == []
    assert body["channel"]["status"] == "active"
    assert body["channel"]["hideNames"] is True
    assert body["channel"]["webhookHint"] == "fedc"


def test_create_and_replace_persist_signed_test_timestamp(env, monkeypatch):
    env.user["id"] = OWNER_ID
    tested_at_1 = "2026-12-29T04:00:00+00:00"
    tested_at_2 = "2026-12-29T04:05:00+00:00"
    now = [1_798_516_800.0]  # 2026-12-29T04:00:00Z
    clock_iso = [tested_at_1]
    monkeypatch.setattr(service, "_time", lambda: now[0])
    monkeypatch.setattr(service, "_now_iso", lambda: clock_iso[0])

    # Candidate test at 04:00:00Z.
    t1 = env.client.post(
        f"{BASE}/test",
        json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL},
    ).json()
    assert t1["ok"] is True
    assert t1["testedAt"] == tested_at_1

    # Save 10 minutes later at 04:10:00Z -> lastTestAt must still be 04:00:00Z.
    now[0] += 600
    clock_iso[0] = "2026-12-29T04:10:00+00:00"
    created = env.client.post(
        BASE,
        json={
            "provider": "slack",
            "label": "alerts",
            "webhookUrl": SLACK_URL,
            "testToken": t1["testToken"],
        },
    )
    assert created.status_code == 201
    cid = created.json()["id"]
    assert created.json()["lastTestAt"] == tested_at_1

    # Test replacement at 04:05:00Z (with its own clock stamp), then replace at 04:12:00Z.
    clock_iso[0] = tested_at_2
    t2 = env.client.post(
        f"{BASE}/test",
        json={"provider": "slack", "webhookUrl": SLACK_URL_2},
    ).json()
    assert t2["ok"] is True
    clock_iso[0] = "2026-12-29T04:12:00+00:00"
    replaced = env.client.put(
        f"{BASE}/{cid}/webhook",
        json={"webhookUrl": SLACK_URL_2, "testToken": t2["testToken"]},
    )
    assert replaced.status_code == 200
    assert replaced.json()["lastTestAt"] == tested_at_2

    # Reusing the same proof later at 04:14:00Z must NOT advance lastTestAt.
    clock_iso[0] = "2026-12-29T04:14:00+00:00"
    replaced_again = env.client.put(
        f"{BASE}/{cid}/webhook",
        json={"webhookUrl": SLACK_URL_2, "testToken": t2["testToken"]},
    )
    assert replaced_again.status_code == 200
    assert replaced_again.json()["lastTestAt"] == tested_at_2
