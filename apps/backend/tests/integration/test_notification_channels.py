"""Integration tests for KAN-139 (B2) Slack and Discord webhook channels against Supabase."""

from __future__ import annotations

import json
import uuid

import httpx
import pytest

from policydesk_api.core.rate_limit import BoundedRateLimiter
from policydesk_api.services import notification_channels as service
from tests.integration.test_audit_log import entries as workspace_audit_entries
from tests.integration.test_audit_log import sql

SLACK_TOKEN = "abcdefghijklmnopqrstuvwx"
SLACK_TOKEN_2 = "zyxwvutsrqponmlkjihgfedc"
SLACK_URL = f"https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}"
SLACK_URL_2 = f"https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN_2}"
DISCORD_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-1234"
DISCORD_URL = f"https://discord.com/api/webhooks/123456789012345678/{DISCORD_TOKEN}"


@pytest.fixture
def mock_webhook(monkeypatch):
    sent: list[httpx.Request] = []
    responses: list[httpx.Response] = [httpx.Response(200, text="ok")]
    limiter = BoundedRateLimiter(window_seconds=600, max_tracked_keys=1000)
    monkeypatch.setattr(service, "get_channel_test_limiter", lambda: limiter)

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        if len(responses) > 1:
            return responses.pop(0)
        return responses[0]

    monkeypatch.setattr(service, "_http_transport", lambda: httpx.MockTransport(handler))
    return sent, responses


def _base(workspace: str) -> str:
    return f"/workspaces/{workspace}/notification-channels"


def test_secrets_table_is_server_only_and_channels_rls_enforces_membership(
    team, person, mock_webhook
):
    # Nobody except service_role may touch notification_channel_secrets.
    for role in ("public", "anon", "authenticated"):
        for privilege in ("select", "insert", "update", "delete"):
            assert (
                sql(
                    f"select has_table_privilege('{role}', "
                    f"'public.notification_channel_secrets', '{privilege}');"
                )
                == "f"
            )
    # Authenticated users may only SELECT public.notification_channels (never mutate directly).
    for privilege in ("insert", "update", "delete"):
        assert (
            sql(
                f"select has_table_privilege('authenticated', "
                f"'public.notification_channels', '{privilege}');"
            )
            == "f"
        )
    assert (
        sql(
            "select has_table_privilege('authenticated', 'public.notification_channels', 'select');"
        )
        == "t"
    )
    assert (
        sql("select has_table_privilege('anon', 'public.notification_channels', 'select');") == "f"
    )

    # Connect one channel as owner.
    base = _base(team.workspace)
    t = team.admin.post(
        f"{base}/test", json={"provider": "slack", "label": "alerts", "webhookUrl": SLACK_URL}
    )
    assert t.status_code == 200, t.text
    created = team.admin.post(
        base,
        json={
            "provider": "slack",
            "label": "alerts",
            "webhookUrl": SLACK_URL,
            "testToken": t.json()["testToken"],
        },
    )
    assert created.status_code == 201, created.text
    cid = created.json()["id"]

    # Active member can read safe metadata (never URL or ciphertext); outsider gets 403.
    member_list = team.member.get(base)
    assert member_list.status_code == 200, member_list.text
    assert member_list.json()["canManage"] is False
    assert len(member_list.json()["items"]) == 1
    assert SLACK_URL not in member_list.text
    assert "ciphertext" not in member_list.text.lower()

    outsider = person("Outsider")
    assert outsider.get(base).status_code == 403

    # Direct RLS check: outsider sees 0 rows; active member sees 1 row.
    outsider_id = outsider.id
    member_id = team.member.id
    for uid, expected_count in ((outsider_id, "0"), (member_id, "1")):
        claims = json.dumps({"sub": str(uuid.UUID(uid)), "role": "authenticated"})
        count = sql(
            f"begin; select set_config('request.jwt.claims', '{claims}', true); "
            f"set local role authenticated; "
            f"select count(*) from public.notification_channels "
            f"where id = '{uuid.UUID(cid)}'; commit;"
        )
        assert count.splitlines()[-1].strip() == expected_count


def test_lifecycle_audit_log_and_secret_cascade_without_leaking_secrets(team, mock_webhook):
    base = _base(team.workspace)
    secret_label = "sensitive-channel-label-xyz"

    # Connect
    t1 = team.admin.post(
        f"{base}/test",
        json={"provider": "slack", "label": secret_label, "webhookUrl": SLACK_URL},
    )
    assert t1.status_code == 200, t1.text
    created = team.admin.post(
        base,
        json={
            "provider": "slack",
            "label": secret_label,
            "webhookUrl": SLACK_URL,
            "testToken": t1.json()["testToken"],
            "hideNames": True,
        },
    )
    assert created.status_code == 201, created.text
    cid = created.json()["id"]

    # Stored ciphertext is encrypted, not plaintext.
    stored = sql(
        f"select webhook_url_ciphertext from public.notification_channel_secrets "
        f"where channel_id = '{uuid.UUID(cid)}';"
    )
    assert stored
    assert SLACK_URL not in stored
    assert "abcdefghijklmnopqrstuvwx" not in stored

    # Update settings
    upd = team.admin.patch(
        f"{base}/{cid}",
        json={"hideNames": False, "enabledEvents": ["workspace.scan_blocked"]},
    )
    assert upd.status_code == 200, upd.text

    # Pause (twice for idempotency) and resume
    assert team.admin.post(f"{base}/{cid}/pause").status_code == 200
    assert team.admin.post(f"{base}/{cid}/pause").status_code == 200
    assert team.admin.post(f"{base}/{cid}/resume").status_code == 200

    # Replace webhook URL after testing new URL
    t2 = team.admin.post(f"{base}/test", json={"provider": "slack", "webhookUrl": SLACK_URL_2})
    assert t2.status_code == 200, t2.text
    rep = team.admin.put(
        f"{base}/{cid}/webhook",
        json={"webhookUrl": SLACK_URL_2, "testToken": t2.json()["testToken"]},
    )
    assert rep.status_code == 200, rep.text
    assert rep.json()["webhookHint"] == "fedc"

    # Disconnect deletes both channel and secret row
    assert team.admin.delete(f"{base}/{cid}").status_code == 204
    assert (
        sql(
            f"select count(*) from public.notification_channel_secrets "
            f"where channel_id = '{uuid.UUID(cid)}';"
        )
        == "0"
    )

    # Audit log has every lifecycle action and zero secrets/URLs/labels
    audit = [
        e for e in workspace_audit_entries(team.workspace) if e["action"].startswith("channel.")
    ]
    actions = [e["action"] for e in audit]
    assert actions == [
        "channel.connected",
        "channel.updated",
        "channel.paused",
        "channel.resumed",
        "channel.replaced",
        "channel.disconnected",
    ]
    serialized = json.dumps(audit)
    assert SLACK_URL not in serialized
    assert SLACK_URL_2 not in serialized
    assert "abcdefghijklmnopqrstuvwx" not in serialized
    assert "zyxwvutsrqponmlkjihgfedc" not in serialized
    assert secret_label not in serialized


def test_security_admin_cannot_manage_and_ten_channel_limit_enforced(team, person, mock_webhook):
    base = _base(team.workspace)
    admin_member = person("SecAdmin")
    join = admin_member.join(team.admin.join_code(team.workspace)["code"])
    assert join.status_code == 200, join.text
    membership = team.admin.membership_in(team.workspace, admin_member)
    promote = team.admin.members(
        "set-role", team.workspace, memberId=membership["id"], role="security_admin"
    )
    assert promote.status_code == 200, promote.text

    # Security admin can read, but cannot connect or test.
    assert admin_member.get(base).status_code == 200
    assert (
        admin_member.post(
            f"{base}/test", json={"provider": "discord", "webhookUrl": DISCORD_URL}
        ).status_code
        == 403
    )

    # Owner can create up to 10 channels; 11th returns 409 channel_limit_reached.
    token = service.issue_test_token(team.workspace, "discord", DISCORD_URL)
    for i in range(10):
        r = team.admin.post(
            base,
            json={
                "provider": "discord",
                "label": f"discord-{i}",
                "webhookUrl": DISCORD_URL,
                "testToken": token,
            },
        )
        assert r.status_code == 201, r.text
    eleventh = team.admin.post(
        base,
        json={
            "provider": "discord",
            "label": "discord-10",
            "webhookUrl": DISCORD_URL,
            "testToken": token,
        },
    )
    assert eleventh.status_code == 409
    assert eleventh.json()["code"] == "channel_limit_reached"
