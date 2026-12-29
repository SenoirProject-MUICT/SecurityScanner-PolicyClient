"""Strict URL allowlist, DNS/SSRF validation, redaction, and safe HTTP delivery for webhooks.

Only official Slack and Discord incoming webhook HTTPS endpoints are accepted. The URL is parsed
and reconstructed from validated parts before any network call. Each delivery resolves the host
again, rejects any non-public address (failing closed), pins the TCP connection to the verified
public IP while preserving TLS SNI/certificate checks for the canonical hostname, disables env
proxies and redirects, enforces strict timeouts, and caps the response body size.
"""

from __future__ import annotations

import json
import math
import re
import socket
import ssl
import typing
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpcore
import httpx

from policydesk_api.core.smtp_destination import _is_public

MAX_WEBHOOK_URL_LENGTH = 512
MAX_RESPONSE_BYTES = 8 * 1024
WEBHOOK_TIMEOUT = httpx.Timeout(connect=5.0, read=5.0, write=5.0, pool=5.0)

ALLOWED_HOSTS: dict[str, frozenset[str]] = {
    "slack": frozenset({"hooks.slack.com", "hooks.slack-gov.com"}),
    "discord": frozenset({"discord.com", "discordapp.com"}),
}

_PATH_PATTERNS: dict[str, re.Pattern[str]] = {
    "slack": re.compile(r"^/services/(T[A-Z0-9]{6,20})/(B[A-Z0-9]{6,20})/([A-Za-z0-9_-]{16,64})$"),
    "discord": re.compile(r"^/api/webhooks/([0-9]{15,22})/([A-Za-z0-9_-]{40,128})$"),
}

_REDACT_PATTERN = re.compile(
    r"https?://(?:hooks\.slack(?:-gov)?\.com/services/[^\s'\"<>]+|"
    r"(?:discord(?:app)?\.com)/api/webhooks/[^\s'\"<>]+)",
    re.IGNORECASE,
)

# Known Slack plain-text webhook error tokens mapped to safe English reasons.
_SLACK_PERMANENT_CODES: dict[str, tuple[str, str]] = {
    "no_service": ("webhook_not_found", "This Slack webhook address no longer exists."),
    "channel_not_found": ("webhook_not_found", "This Slack channel no longer exists."),
    "channel_is_archived": ("channel_archived", "This Slack channel is archived."),
    "action_prohibited": ("action_prohibited", "Posting is not allowed on this Slack channel."),
    "team_access_not_granted": (
        "action_prohibited",
        "Posting is not allowed in this Slack workspace.",
    ),
    "account_inactive": ("webhook_invalid", "This Slack webhook account is inactive."),
    "invalid_token": ("webhook_invalid", "This Slack webhook address is no longer valid."),
    "no_team": ("webhook_not_found", "This Slack workspace no longer exists."),
}


class WebhookDestinationError(Exception):
    """The webhook URL or resolved address is not allowed."""


class WebhookUnresolvedError(Exception):
    """The webhook host could not be resolved right now."""


@dataclass(frozen=True)
class ValidatedWebhook:
    provider: str
    host: str
    path: str
    token: str

    @property
    def url(self) -> str:
        return f"https://{self.host}{self.path}"

    @property
    def hint(self) -> str:
        return self.token[-4:]


@dataclass(frozen=True)
class WebhookSendResult:
    ok: bool
    status: str  # "sent" | "failed"
    error_code: str | None = None
    error_detail: str | None = None
    permanent: bool = False
    retry_after_seconds: float | None = None


def validate_webhook_url(provider: str, raw_url: str) -> ValidatedWebhook:
    """Strictly validate and reconstruct an official Slack or Discord webhook URL."""
    allowed_hosts = ALLOWED_HOSTS.get(provider)
    pattern = _PATH_PATTERNS.get(provider)
    if allowed_hosts is None or pattern is None:
        raise WebhookDestinationError("Choose Slack or Discord.")

    if not isinstance(raw_url, str) or not raw_url or len(raw_url) > MAX_WEBHOOK_URL_LENGTH:
        raise WebhookDestinationError("Enter a valid webhook address.")

    if not raw_url.isascii() or any(
        ord(ch) <= 32 or ord(ch) == 127 or ch in "\\%" for ch in raw_url
    ):
        raise WebhookDestinationError("Enter a valid webhook address.")

    try:
        parsed = urlsplit(raw_url)
    except ValueError:
        raise WebhookDestinationError("Enter a valid webhook address.") from None
    if parsed.scheme != "https":
        raise WebhookDestinationError("Webhook addresses must start with https://.")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise WebhookDestinationError("Enter a valid webhook address.")
    if ":" in parsed.netloc or parsed.netloc.endswith("."):
        raise WebhookDestinationError("Enter a valid webhook address.")
    if parsed.query or parsed.fragment:
        raise WebhookDestinationError(
            "Webhook addresses cannot include query parameters or fragments."
        )

    host = parsed.netloc.lower()
    if host not in allowed_hosts:
        raise WebhookDestinationError(
            "Use an official Slack webhook address (hooks.slack.com)."
            if provider == "slack"
            else "Use an official Discord webhook address (discord.com/api/webhooks/...)."
        )

    match = pattern.fullmatch(parsed.path)
    if match is None:
        raise WebhookDestinationError(
            "Use an official Slack webhook address (hooks.slack.com/services/...)."
            if provider == "slack"
            else "Use an official Discord webhook address (discord.com/api/webhooks/...)."
        )

    token = match.group(match.lastindex or 1)
    # Reconstruct strictly from allowlisted host + validated path segments.
    canonical_path = (
        f"/services/{match.group(1)}/{match.group(2)}/{match.group(3)}"
        if provider == "slack"
        else f"/api/webhooks/{match.group(1)}/{match.group(2)}"
    )
    return ValidatedWebhook(provider=provider, host=host, path=canonical_path, token=token)


def webhook_hint(raw_url: str) -> str:
    """Return only the last 4 characters of a webhook URL's token."""
    cleaned = raw_url.rstrip("/")
    segment = cleaned.rsplit("/", 1)[-1]
    return segment[-4:] if len(segment) >= 4 else ""


def redact_webhook_url(text: str) -> str:
    """Scrub Slack and Discord webhook URLs from arbitrary text."""
    return _REDACT_PATTERN.sub("[redacted-webhook-url]", text)


def resolve_webhook_host(host: str, resolver=socket.getaddrinfo) -> list[str]:
    """Resolve an allowlisted webhook host and reject any non-public address."""
    normalized = host.lower()
    if not any(normalized in hosts for hosts in ALLOWED_HOSTS.values()):
        raise WebhookDestinationError("Webhook host is not allowed.")
    try:
        answers = resolver(normalized, 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise WebhookUnresolvedError() from None
    addresses = list(dict.fromkeys(str(answer[4][0]) for answer in answers))
    if not addresses:
        raise WebhookUnresolvedError()
    if not all(_is_public(address) for address in addresses):
        raise WebhookDestinationError("Webhook host resolved to a disallowed address.")
    return addresses


class _PinnedNetworkBackend(httpcore.NetworkBackend):
    """Connects only to pre-verified public IP addresses for the expected canonical host."""

    def __init__(self, expected_host: str, addresses: list[str]) -> None:
        self._expected_host = expected_host
        self._addresses = list(addresses)
        self._inner = httpcore.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: typing.Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        if host.lower() != self._expected_host or port != 443:
            raise WebhookDestinationError("Unexpected webhook connection target.")
        last_error: Exception | None = None
        for address in self._addresses:
            try:
                return self._inner.connect_tcp(
                    address,
                    port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except Exception as exc:  # Try next verified public address.
                last_error = exc
        raise last_error or OSError("Unable to reach webhook address.")

    def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: typing.Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.NetworkStream:
        raise WebhookDestinationError("Unix socket connections are not allowed.")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


def build_pinned_transport(host: str, addresses: list[str]) -> httpx.HTTPTransport:
    """Create an httpx transport pinned to verified public IPs with TLS hostname verification."""
    ssl_context = ssl.create_default_context()
    ssl_context.minimum_version = ssl.TLSVersion.TLSv1_2
    transport = httpx.HTTPTransport(verify=ssl_context, retries=0, trust_env=False)
    transport._pool = httpcore.ConnectionPool(
        ssl_context=ssl_context,
        max_connections=2,
        max_keepalive_connections=0,
        retries=0,
        network_backend=_PinnedNetworkBackend(host.lower(), addresses),
    )
    return transport


def _read_capped_body(response: httpx.Response) -> tuple[bytes | None, bool]:
    """Read at most MAX_RESPONSE_BYTES from a streaming response."""
    chunks: list[bytes] = []
    total = 0
    for chunk in response.iter_bytes():
        total += len(chunk)
        if total > MAX_RESPONSE_BYTES:
            return None, True
        chunks.append(chunk)
    return b"".join(chunks), False


def _parse_retry_after(provider: str, headers: httpx.Headers, body: bytes) -> float | None:
    """Parse a positive finite Retry-After wait in seconds, clamped to [1, 3600]."""
    raw_header = headers.get("retry-after")
    if raw_header:
        try:
            value = float(raw_header.strip())
            if math.isfinite(value) and value > 0:
                return min(max(value, 1.0), 3600.0)
        except ValueError:
            pass
    if provider == "discord" and body:
        try:
            payload = json.loads(body.decode("utf-8", errors="ignore"))
        except ValueError:
            return None
        if isinstance(payload, dict):
            raw_body = payload.get("retry_after")
            if isinstance(raw_body, int | float) and not isinstance(raw_body, bool):
                value = float(raw_body)
                if math.isfinite(value) and value > 0:
                    return min(max(value, 1.0), 3600.0)
    return None


def _map_failure(
    provider: str, status_code: int, body: bytes, headers: httpx.Headers | None = None
) -> WebhookSendResult:
    if 300 <= status_code < 400:
        return WebhookSendResult(
            ok=False,
            status="failed",
            error_code="redirect_refused",
            error_detail="The webhook server returned a redirect, which Zentra refuses.",
            permanent=False,
        )

    if provider == "slack":
        token = body.decode("utf-8", errors="ignore").strip().lower()
        if token in _SLACK_PERMANENT_CODES:
            code, detail = _SLACK_PERMANENT_CODES[token]
            return WebhookSendResult(
                ok=False, status="failed", error_code=code, error_detail=detail, permanent=True
            )
        if status_code in (404, 410):
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="channel_archived" if status_code == 410 else "webhook_not_found",
                error_detail=(
                    "This Slack channel is archived."
                    if status_code == 410
                    else "This Slack webhook address no longer exists."
                ),
                permanent=True,
            )
        if status_code == 403:
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="action_prohibited",
                error_detail="Posting is not allowed on this Slack channel.",
                permanent=True,
            )
    else:
        if status_code == 401:
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="webhook_invalid",
                error_detail="This Discord webhook address is no longer valid.",
                permanent=True,
            )
        if status_code == 403:
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="action_prohibited",
                error_detail="Posting is not allowed on this Discord channel.",
                permanent=True,
            )
        if status_code in (404, 410):
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="webhook_not_found",
                error_detail="This Discord webhook address no longer exists.",
                permanent=True,
            )

    if status_code == 429:
        name = "Slack" if provider == "slack" else "Discord"
        retry_after = _parse_retry_after(provider, headers or httpx.Headers(), body)
        return WebhookSendResult(
            ok=False,
            status="failed",
            error_code="rate_limited",
            error_detail=f"{name} asked Zentra to slow down. Try again shortly.",
            permanent=False,
            retry_after_seconds=retry_after,
        )

    if status_code >= 500:
        name = "Slack" if provider == "slack" else "Discord"
        return WebhookSendResult(
            ok=False,
            status="failed",
            error_code="provider_unavailable",
            error_detail=f"{name} could not be reached. Try again shortly.",
            permanent=False,
        )

    return WebhookSendResult(
        ok=False,
        status="failed",
        error_code="rejected",
        error_detail="The webhook rejected the message.",
        permanent=False,
    )


def send_webhook_json(
    target: ValidatedWebhook,
    payload: dict,
    *,
    transport: httpx.BaseTransport | None = None,
) -> WebhookSendResult:
    """POST one JSON payload to a validated webhook target with full SSRF/timeout/size guards."""
    active_transport = transport
    if active_transport is None:
        try:
            addresses = resolve_webhook_host(target.host)
        except WebhookDestinationError:
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="destination_blocked",
                error_detail="This webhook address cannot be used.",
                permanent=False,
            )
        except WebhookUnresolvedError:
            return WebhookSendResult(
                ok=False,
                status="failed",
                error_code="dns_failed",
                error_detail="Could not look up the webhook server. Try again shortly.",
                permanent=False,
            )
        active_transport = build_pinned_transport(target.host, addresses)

    try:
        with httpx.Client(
            transport=active_transport,
            follow_redirects=False,
            timeout=WEBHOOK_TIMEOUT,
            trust_env=False,
        ) as client:
            with client.stream(
                "POST",
                target.url,
                json=payload,
                headers={"Content-Type": "application/json", "User-Agent": "Zentra-Webhook/1"},
            ) as response:
                body, too_large = _read_capped_body(response)
                if too_large or body is None:
                    return WebhookSendResult(
                        ok=False,
                        status="failed",
                        error_code="response_too_large",
                        error_detail="The webhook server returned an unexpectedly large response.",
                        permanent=False,
                    )
                if 200 <= response.status_code < 300:
                    return WebhookSendResult(ok=True, status="sent")
                return _map_failure(target.provider, response.status_code, body, response.headers)
    except WebhookDestinationError:
        return WebhookSendResult(
            ok=False,
            status="failed",
            error_code="destination_blocked",
            error_detail="This webhook address cannot be used.",
            permanent=False,
        )
    except httpx.TimeoutException:
        return WebhookSendResult(
            ok=False,
            status="failed",
            error_code="timeout",
            error_detail="The webhook server took too long to answer. Try again shortly.",
            permanent=False,
        )
    except httpx.HTTPError:
        return WebhookSendResult(
            ok=False,
            status="failed",
            error_code="network_error",
            error_detail="Could not reach the webhook server. Try again shortly.",
            permanent=False,
        )
