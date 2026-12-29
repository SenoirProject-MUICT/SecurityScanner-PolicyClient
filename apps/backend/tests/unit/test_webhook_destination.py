"""Strict URL allowlist, SSRF/DNS checks, redaction, and safe HTTP sending for webhook channels."""

from __future__ import annotations

import socket

import httpx
import pytest

from policydesk_api.core.webhook_destination import (
    MAX_RESPONSE_BYTES,
    WebhookDestinationError,
    WebhookUnresolvedError,
    build_pinned_transport,
    redact_webhook_url,
    resolve_webhook_host,
    send_webhook_json,
    validate_webhook_url,
    webhook_hint,
)

SLACK_TOKEN = "abcdefghijklmnopqrstuvwx"
SLACK_URL = f"https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}"
SLACK_GOV_TOKEN = "1234567890abcdefghijklmn"
SLACK_GOV_URL = f"https://hooks.slack-gov.com/services/T99999XYZAB/B99999XYZAB/{SLACK_GOV_TOKEN}"
DISCORD_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-1234"
DISCORD_URL = f"https://discord.com/api/webhooks/123456789012345678/{DISCORD_TOKEN}"
DISCORD_LEGACY_URL = f"https://discordapp.com/api/webhooks/123456789012345678/{DISCORD_TOKEN}"


def answers(*addresses: str):
    def resolver(host: str, port: int, **_):
        return [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, port)) for address in addresses
        ]

    return resolver


@pytest.mark.parametrize(
    ("provider", "raw", "expected_host"),
    [
        ("slack", SLACK_URL, "hooks.slack.com"),
        ("slack", SLACK_GOV_URL, "hooks.slack-gov.com"),
        ("slack", SLACK_URL.replace("hooks.slack.com", "HOOKS.SLACK.COM"), "hooks.slack.com"),
        ("discord", DISCORD_URL, "discord.com"),
        ("discord", DISCORD_LEGACY_URL, "discordapp.com"),
    ],
)
def test_valid_webhook_urls_are_canonicalised(provider: str, raw: str, expected_host: str):
    target = validate_webhook_url(provider, raw)

    assert target.provider == provider
    assert target.host == expected_host
    assert target.url.startswith(f"https://{expected_host}/")
    assert target.url == f"https://{expected_host}{target.path}"


@pytest.mark.parametrize(
    ("provider", "raw"),
    [
        # Wrong scheme
        ("slack", SLACK_URL.replace("https://", "http://")),
        ("discord", DISCORD_URL.replace("https://", "http://")),
        (
            "slack",
            f"ftp://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}",
        ),
        ("slack", "javascript:alert(1)"),
        # Explicit ports
        ("slack", SLACK_URL.replace("hooks.slack.com", "hooks.slack.com:443")),
        ("slack", SLACK_URL.replace("hooks.slack.com", "hooks.slack.com:8443")),
        ("discord", DISCORD_URL.replace("discord.com", "discord.com:443")),
        # Userinfo / @ tricks
        ("slack", SLACK_URL.replace("https://", "https://user:pass@")),
        ("slack", SLACK_URL.replace("https://", "https://hooks.slack.com@evil.example/")),
        # Query / fragment / trailing slash / traversal
        ("slack", f"{SLACK_URL}?foo=bar"),
        ("slack", f"{SLACK_URL}#frag"),
        ("slack", f"{SLACK_URL}/"),
        ("discord", f"{DISCORD_URL}?wait=true"),
        ("discord", f"{DISCORD_URL}#x"),
        ("discord", f"{DISCORD_URL}/"),
        (
            "slack",
            f"https://hooks.slack.com/services/../services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}",
        ),
        (
            "slack",
            "https://hooks.slack.com/services/T01234ABCDE/B01234ABCDE/abcdef%2fghijklmnopqrstuvwx",
        ),
        (
            "slack",
            f"https://hooks.slack.com//services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}",
        ),
        # Host spoofing / subdomains / trailing dot / IPs
        (
            "slack",
            f"https://evil.hooks.slack.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}",
        ),
        (
            "slack",
            f"https://hooks.slack.com.evil.com/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}",
        ),
        (
            "slack",
            f"https://hooks.slack.com./services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}",
        ),
        ("slack", f"https://127.0.0.1/services/T01234ABCDE/B01234ABCDE/{SLACK_TOKEN}"),
        ("slack", "https://169.254.169.254/latest/meta-data/"),
        ("discord", "https://[::1]/api/webhooks/123456789012345678/" + DISCORD_TOKEN),
        ("discord", "https://canary.discord.com/api/webhooks/123456789012345678/" + DISCORD_TOKEN),
        ("discord", "https://evil.com/api/webhooks/123456789012345678/" + DISCORD_TOKEN),
        # Cross-provider mismatch
        ("slack", DISCORD_URL),
        ("discord", SLACK_URL),
        # Control chars, whitespace, backslashes, too short/long
        ("slack", f" {SLACK_URL}"),
        ("slack", f"{SLACK_URL}\n"),
        ("slack", SLACK_URL.replace("/", "\\")),
        ("slack", "https://hooks.slack.com/services/T1/B1/short"),
        ("discord", "https://discord.com/api/webhooks/123/short"),
        ("slack", "https://[broken/"),
        ("discord", "https://[invalid-ipv6/api/webhooks/123456789012345678/" + DISCORD_TOKEN),
        ("slack", ""),
        ("slack", SLACK_URL + "a" * 600),
    ],
)
def test_invalid_webhook_urls_are_rejected(provider: str, raw: str):
    with pytest.raises(WebhookDestinationError):
        validate_webhook_url(provider, raw)


def test_webhook_hint_keeps_only_last_four_characters():
    assert webhook_hint(SLACK_URL) == "uvwx"
    assert webhook_hint(DISCORD_URL) == "1234"


def test_redact_webhook_url_scrubs_slack_and_discord_addresses():
    text = f"failed calling {SLACK_URL} and {DISCORD_URL} plus {SLACK_GOV_URL}"
    cleaned = redact_webhook_url(text)

    assert "abcdefghijklmnopqrstuvwx" not in cleaned
    assert DISCORD_TOKEN not in cleaned
    assert "1234567890abcdefghijklmn" not in cleaned
    assert "[redacted-webhook-url]" in cleaned


def test_resolve_webhook_host_returns_public_addresses():
    assert resolve_webhook_host(
        "hooks.slack.com", resolver=answers("54.172.1.10", "54.172.1.10")
    ) == ["54.172.1.10"]


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "0.0.0.0",
        "10.0.0.1",
        "172.16.5.4",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "100.100.100.200",
        "168.63.129.16",
        "::1",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "64:ff9b::7f00:1",
        "2002:7f00:1::1",
    ],
)
def test_resolve_webhook_host_refuses_non_public_addresses(address: str):
    with pytest.raises(WebhookDestinationError):
        resolve_webhook_host("hooks.slack.com", resolver=answers("54.172.1.10", address))


def test_resolve_webhook_host_refuses_unknown_host_or_dns_failure():
    def boom(*_, **__):
        raise socket.gaierror("fail")

    with pytest.raises(WebhookDestinationError):
        resolve_webhook_host("evil.example", resolver=answers("54.172.1.10"))
    with pytest.raises(WebhookUnresolvedError):
        resolve_webhook_host("hooks.slack.com", resolver=boom)
    with pytest.raises(WebhookUnresolvedError):
        resolve_webhook_host("hooks.slack.com", resolver=answers())


def test_send_webhook_json_succeeds_for_slack_and_discord():
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, text="ok")

    target = validate_webhook_url("slack", SLACK_URL)
    result = send_webhook_json(
        target,
        {"text": "Test message from Zentra"},
        transport=httpx.MockTransport(handler),
    )

    assert result.ok is True
    assert result.status == "sent"
    assert result.error_code is None
    assert len(seen) == 1
    assert str(seen[0].url) == target.url
    assert seen[0].method == "POST"


def test_send_webhook_json_refuses_redirects_without_following():
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(302, headers={"Location": "http://169.254.169.254/latest/meta-data/"})

    target = validate_webhook_url("slack", SLACK_URL)
    result = send_webhook_json(
        target,
        {"text": "Test"},
        transport=httpx.MockTransport(handler),
    )

    assert calls == 1
    assert result.ok is False
    assert result.error_code == "redirect_refused"
    assert "169.254.169.254" not in (result.error_detail or "")


def test_send_webhook_json_caps_response_body_size():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"x" * (MAX_RESPONSE_BYTES + 100))

    target = validate_webhook_url("slack", SLACK_URL)
    result = send_webhook_json(
        target,
        {"text": "Test"},
        transport=httpx.MockTransport(handler),
    )

    assert result.ok is False
    assert result.error_code == "response_too_large"


@pytest.mark.parametrize(
    ("provider", "status_code", "body", "expected_code", "expected_permanent"),
    [
        ("slack", 403, "action_prohibited", "action_prohibited", True),
        ("slack", 404, "no_service", "webhook_not_found", True),
        ("slack", 410, "channel_is_archived", "channel_archived", True),
        ("slack", 429, "rate_limited", "rate_limited", False),
        ("slack", 500, "internal secret trace", "provider_unavailable", False),
        ("discord", 401, '{"message": "Invalid Webhook Token"}', "webhook_invalid", True),
        ("discord", 403, '{"message": "Missing Access"}', "action_prohibited", True),
        ("discord", 404, '{"message": "Unknown Webhook"}', "webhook_not_found", True),
        ("discord", 429, '{"retry_after": 1}', "rate_limited", False),
        ("discord", 503, "upstream boom", "provider_unavailable", False),
    ],
)
def test_send_webhook_json_maps_errors_safely_without_leaking_body(
    provider: str,
    status_code: int,
    body: str,
    expected_code: str,
    expected_permanent: bool,
):
    raw_url = SLACK_URL if provider == "slack" else DISCORD_URL
    target = validate_webhook_url(provider, raw_url)
    result = send_webhook_json(
        target,
        {"text": "Test"} if provider == "slack" else {"content": "Test"},
        transport=httpx.MockTransport(lambda req: httpx.Response(status_code, text=body)),
    )

    assert result.ok is False
    assert result.error_code == expected_code
    assert result.permanent is expected_permanent
    assert "internal secret trace" not in (result.error_detail or "")
    assert "upstream boom" not in (result.error_detail or "")
    assert raw_url not in (result.error_detail or "")


def test_send_webhook_json_handles_timeout_and_network_errors():
    target = validate_webhook_url("slack", SLACK_URL)

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout(f"timeout reaching {SLACK_URL}", request=request)

    result = send_webhook_json(target, {"text": "Test"}, transport=httpx.MockTransport(timeout))
    assert result.ok is False
    assert result.error_code == "timeout"
    assert SLACK_URL not in (result.error_detail or "")


def test_send_webhook_json_uses_pinned_ip_transport_without_trust_env(monkeypatch):
    seen_hosts: list[str] = []

    def fake_resolve(host: str, resolver=None):
        seen_hosts.append(host)
        return ["54.172.1.10"]

    monkeypatch.setattr(
        "policydesk_api.core.webhook_destination.resolve_webhook_host", fake_resolve
    )
    pinned = build_pinned_transport("hooks.slack.com", ["54.172.1.10"])
    assert pinned is not None
    # Verify trust_env is disabled in send_webhook_json when no custom transport is supplied.
    monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:9")
    monkeypatch.setattr(
        "policydesk_api.core.webhook_destination.build_pinned_transport",
        lambda host, addresses: httpx.MockTransport(lambda req: httpx.Response(200, text="ok")),
    )
    target = validate_webhook_url("slack", SLACK_URL)
    result = send_webhook_json(target, {"text": "Test"})
    assert result.ok is True
    assert seen_hosts == ["hooks.slack.com"]
