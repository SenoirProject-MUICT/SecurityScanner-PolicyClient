"""Workspace Slack and Discord webhook channels service (KAN-139 / B2).

Authorization rules:
- Reading safe channel metadata (never the URL or ciphertext): any active workspace member.
- Connecting, testing, updating, pausing, resuming, replacing, and disconnecting: workspace owner only.

Webhook URLs are strictly validated, reconstructed, encrypted with MultiFernet under a
domain-separated key, stored only in the server-only notification_channel_secrets table, and
never returned or logged.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import threading
import time
from datetime import UTC, datetime
from typing import Any

import httpx
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.core.permissions import OWNER, require_owner, require_reviewer_or_above
from policydesk_api.core.rate_limit import get_channel_test_limiter
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.webhook_destination import (
    WebhookDestinationError,
    send_webhook_json,
    validate_webhook_url,
)
from policydesk_api.repositories import notification_channels as repo
from policydesk_api.repositories.notification_channels import (
    ChannelLimitError,
    RevisionConflictError,
)
from policydesk_api.schemas.notification_channels import (
    ALL_CHANNEL_EVENTS,
    DEFAULT_ENABLED_EVENTS,
    ChannelCreateInput,
    ChannelTestCandidateInput,
    ChannelUpdateInput,
    ChannelWebhookReplaceInput,
)
from policydesk_api.services import webhook_payloads

logger = logging.getLogger("policydesk.api.notification_channels")

KEY_VERSION = 1
_WEBHOOK_KEY_CONTEXT = f"notification-webhook:v{KEY_VERSION}:"
_TEST_PROOF_CONTEXT = f"notification-webhook-test-proof:v{KEY_VERSION}:"

MAX_CHANNELS_PER_WORKSPACE = 10
TESTS_PER_BUCKET = 5
TESTS_PER_WORKSPACE_CEILING = 15
TEST_TOKEN_TTL_SECONDS = 15 * 60

NOT_FOUND = "Channel not found."
OWNER_ONLY = "Only the workspace owner can manage Slack and Discord channels."
UNREADABLE_REASON = "Saved address cannot be read. Replace the webhook URL."
TEST_REQUIRED_DETAIL = "Send a successful test message to this webhook address first."
LIMIT_DETAIL = f"This workspace already has {MAX_CHANNELS_PER_WORKSPACE} channels."
CONFLICT_DETAIL = "This channel changed. Reload and try again."
RATE_LIMIT_DETAIL = "Too many test messages. Try again in a few minutes."
STALE_TEST_DETAIL = "The webhook address changed while this test was running."

_rate_lock = threading.Lock()


def _time() -> float:
    return time.time()


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _http_transport() -> httpx.BaseTransport | None:
    """Hook for unit tests to substitute a mock transport. Production uses pinned IP transport."""
    return None


def _key_sources() -> list[str]:
    settings = get_settings()
    return [
        secret
        for secret in (
            settings.notification_encryption_key,
            settings.join_code_encryption_key,
            settings.supabase_service_role_key,
        )
        if secret
    ]


def _cipher() -> MultiFernet:
    sources = _key_sources()
    if not sources:
        raise CodedError(503, "temporarily_unavailable", "The server has no encryption key.")
    keys = [
        Fernet(
            base64.urlsafe_b64encode(
                hashlib.sha256(f"{_WEBHOOK_KEY_CONTEXT}{secret}".encode()).digest()
            )
        )
        for secret in sources
    ]
    return MultiFernet(keys)


def _proof_keys() -> list[bytes]:
    sources = _key_sources()
    if not sources:
        raise CodedError(503, "temporarily_unavailable", "The server has no encryption key.")
    return [
        hashlib.sha256(f"{_TEST_PROOF_CONTEXT}{secret}".encode()).digest() for secret in sources
    ]


def encrypt_webhook_url(canonical_url: str) -> str:
    """Encrypt a validated canonical webhook URL for server-only storage."""
    return _cipher().encrypt(canonical_url.encode()).decode()


def decrypt_webhook_url(ciphertext: str) -> str | None:
    """Decrypt a stored webhook URL, or return None if the server's key changed."""
    try:
        return _cipher().decrypt(ciphertext.encode()).decode()
    except InvalidToken:
        logger.error("A saved notification channel webhook cannot be decrypted.")
        return None


def _url_digest(canonical_url: str) -> str:
    return hashlib.sha256(canonical_url.encode()).hexdigest()


def _sign_proof(body_b64: bytes, key: bytes) -> str:
    return base64.urlsafe_b64encode(hmac.new(key, body_b64, hashlib.sha256).digest()).decode()


def issue_test_token(
    workspace_id: str,
    provider: str,
    canonical_url: str,
    *,
    tested_at: str | None = None,
) -> str:
    """Issue a short-lived HMAC proof binding a successful test to workspace, provider, URL, and time."""
    stamp = tested_at or _now_iso()
    payload = {
        "w": workspace_id,
        "p": provider,
        "u": _url_digest(canonical_url),
        "t": stamp,
        "e": int(_time()) + TEST_TOKEN_TTL_SECONDS,
    }
    body = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
    )
    sig = _sign_proof(body, _proof_keys()[0])
    return f"{body.decode()}.{sig}"


def verify_test_token_timestamp(
    token: str, workspace_id: str, provider: str, canonical_url: str
) -> str | None:
    """Verify a test proof token and return its signed testedAt timestamp, or None."""
    if not token or not token.isascii() or "." not in token:
        return None
    body_str, _, sig = token.partition(".")
    if not body_str or not sig or "." in sig:
        return None
    body = body_str.encode()
    keys = _proof_keys()
    if not any(hmac.compare_digest(sig, _sign_proof(body, key)) for key in keys):
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(body).decode())
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    expires = payload.get("e")
    if not isinstance(expires, int) or expires < int(_time()):
        return None
    digest = payload.get("u")
    if not isinstance(digest, str) or not digest.isascii():
        return None
    tested_at = payload.get("t")
    if not isinstance(tested_at, str) or not tested_at.isascii():
        return None
    try:
        parsed_time = datetime.fromisoformat(tested_at)
    except ValueError:
        return None
    if parsed_time.tzinfo is None:
        return None
    if (
        payload.get("w") == workspace_id
        and payload.get("p") == provider
        and hmac.compare_digest(digest, _url_digest(canonical_url))
    ):
        return tested_at
    return None


def verify_test_token(token: str, workspace_id: str, provider: str, canonical_url: str) -> bool:
    """Verify a test proof token without revealing which check failed."""
    return verify_test_token_timestamp(token, workspace_id, provider, canonical_url) is not None


def _reserve_test_slot(workspace_id: str, bucket_key: str) -> None:
    limiter = get_channel_test_limiter()
    workspace_key = f"ws:{workspace_id}:all"
    with _rate_lock:
        bucket_wait = limiter.retry_after(bucket_key, TESTS_PER_BUCKET)
        ws_wait = limiter.retry_after(workspace_key, TESTS_PER_WORKSPACE_CEILING)
        wait = max(bucket_wait or 0, ws_wait or 0)
        if wait > 0:
            raise CodedError(429, "rate_limited", RATE_LIMIT_DETAIL, retry_after=wait)
        limiter.record(bucket_key)
        limiter.record(workspace_key)


def _database(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except (ChannelLimitError, RevisionConflictError):
        raise
    except (APIError, httpx.HTTPError):
        # Database errors could quote row contents, so they are neither chained nor logged raw.
        logger.error("Notification channel data could not be read or saved.")
        raise CodedError(
            503, "temporarily_unavailable", "Notification channels are unavailable. Try again."
        ) from None


def _check_secret_readable(admin: Any, channel_id: str) -> bool:
    secret_row = _database(repo.get_secret, admin, channel_id)
    if not secret_row:
        return False
    return decrypt_webhook_url(secret_row["webhook_url_ciphertext"]) is not None


def _present(row: dict, *, secret_readable: bool) -> dict:
    status = row["status"] if secret_readable else "broken"
    broken_reason = row.get("broken_reason")
    if not secret_readable and not broken_reason:
        broken_reason = UNREADABLE_REASON
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "provider": row["provider"],
        "label": row["label"],
        "webhookHint": row["webhook_hint"],
        "status": status,
        "paused": bool(row["paused"]),
        "hideNames": bool(row["hide_names"]),
        "enabledEvents": list(row["enabled_events"]),
        "secretReadable": secret_readable,
        "lastTestAt": row.get("last_test_at"),
        "lastTestStatus": row.get("last_test_status"),
        "lastTestError": row.get("last_test_error"),
        "lastDeliveryAt": row.get("last_delivery_at"),
        "lastDeliveryStatus": row.get("last_delivery_status"),
        "lastDeliveryError": row.get("last_delivery_error"),
        "brokenReason": broken_reason,
        "brokenAt": row.get("broken_at"),
        "revision": row["revision"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _event_options() -> list[dict]:
    defaults = set(DEFAULT_ENABLED_EVENTS)
    return [{"key": key, "defaultEnabled": key in defaults} for key in ALL_CHANNEL_EVENTS]


def _validate_target(provider: str, raw_url: str):
    try:
        return validate_webhook_url(provider, raw_url)
    except WebhookDestinationError as exc:
        raise CodedError(422, "webhook_url_invalid", str(exc)) from None


def _require_member(user: AuthenticatedUser, workspace_id: str) -> dict:
    return require_reviewer_or_above(user.supabase, workspace_id, user.id)


def _require_channel_owner(user: AuthenticatedUser, workspace_id: str) -> dict:
    return require_owner(user.supabase, workspace_id, user.id, OWNER_ONLY)


def list_channels(user: AuthenticatedUser, workspace_id: str) -> dict:
    membership = _require_member(user, workspace_id)
    rows = _database(repo.list_channels, user.supabase, workspace_id)
    admin = get_admin_client()
    items = [
        _present(row, secret_readable=_check_secret_readable(admin, row["id"])) for row in rows
    ]
    return {
        "items": items,
        "limit": MAX_CHANNELS_PER_WORKSPACE,
        "canManage": membership["role"] == OWNER,
        "eventOptions": _event_options(),
    }


def get_channel(user: AuthenticatedUser, workspace_id: str, channel_id: str) -> dict:
    _require_member(user, workspace_id)
    row = _database(repo.get_channel, user.supabase, workspace_id, channel_id)
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    admin = get_admin_client()
    return _present(row, secret_readable=_check_secret_readable(admin, row["id"]))


def test_candidate_webhook(
    user: AuthenticatedUser, workspace_id: str, payload: ChannelTestCandidateInput
) -> dict:
    _require_channel_owner(user, workspace_id)
    target = _validate_target(payload.provider, payload.webhook_url.get_secret_value())
    _reserve_test_slot(workspace_id, f"ws:{workspace_id}:candidate")
    workspace_name = _database(repo.get_workspace_name, user.supabase, workspace_id)
    body = webhook_payloads.build_test_payload(
        target.provider,
        label=payload.label,
        workspace_name=workspace_name,
        hide_names=payload.hide_names,
    )
    result = send_webhook_json(target, body, transport=_http_transport())
    tested_at = _now_iso()
    token = (
        issue_test_token(workspace_id, target.provider, target.url, tested_at=tested_at)
        if result.ok
        else None
    )
    return {
        "ok": result.ok,
        "status": result.status,
        "testedAt": tested_at,
        "webhookHint": target.hint,
        "errorCode": result.error_code,
        "errorDetail": result.error_detail,
        "permanent": result.permanent,
        "testToken": token,
        "channel": None,
    }


def create_channel(user: AuthenticatedUser, workspace_id: str, payload: ChannelCreateInput) -> dict:
    _require_channel_owner(user, workspace_id)
    target = _validate_target(payload.provider, payload.webhook_url.get_secret_value())
    tested_at = verify_test_token_timestamp(
        payload.test_token, workspace_id, target.provider, target.url
    )
    if tested_at is None:
        raise CodedError(409, "successful_test_required", TEST_REQUIRED_DETAIL)
    enabled_events = (
        list(payload.enabled_events)
        if payload.enabled_events is not None
        else list(DEFAULT_ENABLED_EVENTS)
    )
    ciphertext = encrypt_webhook_url(target.url)
    admin = get_admin_client()
    try:
        row = _database(
            repo.create_channel,
            admin,
            workspace_id=workspace_id,
            provider=target.provider,
            label=payload.label,
            webhook_hint=target.hint,
            webhook_url_ciphertext=ciphertext,
            key_version=KEY_VERSION,
            hide_names=payload.hide_names,
            enabled_events=enabled_events,
            last_test_at=tested_at,
            actor_id=user.id,
        )
    except ChannelLimitError:
        raise CodedError(409, "channel_limit_reached", LIMIT_DETAIL) from None
    return _present(row, secret_readable=True)


def _stale_test_response(admin: Any, workspace_id: str, channel_id: str, tested_at: str) -> dict:
    latest = _database(repo.get_channel, admin, workspace_id, channel_id)
    if latest is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return {
        "ok": False,
        "status": "failed",
        "testedAt": tested_at,
        "webhookHint": latest["webhook_hint"],
        "errorCode": "stale_test",
        "errorDetail": STALE_TEST_DETAIL,
        "permanent": False,
        "testToken": None,
        "channel": _present(latest, secret_readable=_check_secret_readable(admin, channel_id)),
    }


def test_saved_channel(user: AuthenticatedUser, workspace_id: str, channel_id: str) -> dict:
    _require_channel_owner(user, workspace_id)
    admin = get_admin_client()
    row = _database(repo.get_channel, admin, workspace_id, channel_id)
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    _reserve_test_slot(workspace_id, f"ws:{workspace_id}:channel:{channel_id}")

    tested_at = _now_iso()
    webhook_version = row["webhook_version"]
    secret_row = _database(repo.get_secret, admin, channel_id)
    # Recheck metadata after reading the secret so a concurrent edit or rotation aborts before sending.
    fresh = _database(repo.get_channel, admin, workspace_id, channel_id)
    if fresh is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if fresh["revision"] != row["revision"] or fresh["webhook_version"] != webhook_version:
        return _stale_test_response(admin, workspace_id, channel_id, tested_at)
    raw_url = decrypt_webhook_url(secret_row["webhook_url_ciphertext"]) if secret_row else None
    if raw_url is None:
        updated = _database(
            repo.update_status,
            admin,
            workspace_id,
            channel_id,
            {
                "status": "broken",
                "broken_reason": UNREADABLE_REASON,
                "broken_at": tested_at,
                "last_test_at": tested_at,
                "last_test_status": "failed",
                "last_test_error": UNREADABLE_REASON,
            },
            webhook_version=webhook_version,
        )
        if updated is None:
            return _stale_test_response(admin, workspace_id, channel_id, tested_at)
        return {
            "ok": False,
            "status": "failed",
            "testedAt": tested_at,
            "webhookHint": row["webhook_hint"],
            "errorCode": "encryption_key_changed",
            "errorDetail": UNREADABLE_REASON,
            "permanent": True,
            "testToken": None,
            "channel": _present(updated, secret_readable=False),
        }

    try:
        target = validate_webhook_url(row["provider"], raw_url)
    except WebhookDestinationError:
        reason = "Saved address is no longer allowed. Replace the webhook URL."
        updated = _database(
            repo.update_status,
            admin,
            workspace_id,
            channel_id,
            {
                "status": "broken",
                "broken_reason": reason,
                "broken_at": tested_at,
                "last_test_at": tested_at,
                "last_test_status": "failed",
                "last_test_error": reason,
            },
            webhook_version=webhook_version,
        )
        if updated is None:
            return _stale_test_response(admin, workspace_id, channel_id, tested_at)
        return {
            "ok": False,
            "status": "failed",
            "testedAt": tested_at,
            "webhookHint": row["webhook_hint"],
            "errorCode": "webhook_url_invalid",
            "errorDetail": reason,
            "permanent": True,
            "testToken": None,
            "channel": _present(updated, secret_readable=True),
        }

    workspace_name = _database(repo.get_workspace_name, admin, workspace_id)
    body = webhook_payloads.build_test_payload(
        target.provider,
        label=row["label"],
        workspace_name=workspace_name,
        hide_names=bool(row["hide_names"]),
    )
    result = send_webhook_json(target, body, transport=_http_transport())
    status_update: dict[str, Any] = {
        "last_test_at": tested_at,
        "last_test_status": result.status,
        "last_test_error": result.error_detail,
    }
    if result.ok:
        status_update.update({"status": "active", "broken_reason": None, "broken_at": None})
    elif result.permanent:
        status_update.update(
            {"status": "broken", "broken_reason": result.error_detail, "broken_at": tested_at}
        )
    updated = _database(
        repo.update_status,
        admin,
        workspace_id,
        channel_id,
        status_update,
        webhook_version=webhook_version,
    )
    if updated is None:
        return _stale_test_response(admin, workspace_id, channel_id, tested_at)
    return {
        "ok": result.ok,
        "status": result.status,
        "testedAt": tested_at,
        "webhookHint": target.hint,
        "errorCode": result.error_code,
        "errorDetail": result.error_detail,
        "permanent": result.permanent,
        "testToken": None,
        "channel": _present(updated, secret_readable=True),
    }


def update_channel(
    user: AuthenticatedUser,
    workspace_id: str,
    channel_id: str,
    payload: ChannelUpdateInput,
) -> dict:
    _require_channel_owner(user, workspace_id)
    values: dict[str, Any] = {"updated_by": user.id}
    if payload.label is not None:
        values["label"] = payload.label
    if payload.hide_names is not None:
        values["hide_names"] = payload.hide_names
    if payload.enabled_events is not None:
        values["enabled_events"] = list(payload.enabled_events)
    admin = get_admin_client()
    try:
        updated = _database(
            repo.update_channel,
            admin,
            workspace_id,
            channel_id,
            values,
            expected_revision=payload.expected_revision,
        )
    except RevisionConflictError:
        raise CodedError(409, "revision_conflict", CONFLICT_DETAIL) from None
    if updated is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return _present(updated, secret_readable=_check_secret_readable(admin, channel_id))


def _set_paused(user: AuthenticatedUser, workspace_id: str, channel_id: str, paused: bool) -> dict:
    _require_channel_owner(user, workspace_id)
    admin = get_admin_client()
    current = _database(repo.get_channel, admin, workspace_id, channel_id)
    if current is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if bool(current["paused"]) == paused:
        return _present(current, secret_readable=_check_secret_readable(admin, channel_id))
    try:
        updated = _database(
            repo.update_channel,
            admin,
            workspace_id,
            channel_id,
            {"paused": paused, "updated_by": user.id},
            expected_revision=current["revision"],
        )
    except RevisionConflictError:
        raise CodedError(409, "revision_conflict", CONFLICT_DETAIL) from None
    if updated is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return _present(updated, secret_readable=_check_secret_readable(admin, channel_id))


def pause_channel(user: AuthenticatedUser, workspace_id: str, channel_id: str) -> dict:
    return _set_paused(user, workspace_id, channel_id, True)


def resume_channel(user: AuthenticatedUser, workspace_id: str, channel_id: str) -> dict:
    return _set_paused(user, workspace_id, channel_id, False)


def replace_webhook(
    user: AuthenticatedUser,
    workspace_id: str,
    channel_id: str,
    payload: ChannelWebhookReplaceInput,
) -> dict:
    _require_channel_owner(user, workspace_id)
    admin = get_admin_client()
    current = _database(repo.get_channel, admin, workspace_id, channel_id)
    if current is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    target = _validate_target(current["provider"], payload.webhook_url.get_secret_value())
    tested_at = verify_test_token_timestamp(
        payload.test_token, workspace_id, target.provider, target.url
    )
    if tested_at is None:
        raise CodedError(409, "successful_test_required", TEST_REQUIRED_DETAIL)
    ciphertext = encrypt_webhook_url(target.url)
    outcome = _database(
        repo.replace_webhook,
        admin,
        workspace_id=workspace_id,
        channel_id=channel_id,
        expected_revision=payload.expected_revision,
        webhook_hint=target.hint,
        webhook_url_ciphertext=ciphertext,
        key_version=KEY_VERSION,
        last_test_at=tested_at,
        actor_id=user.id,
    )
    result = outcome.get("result")
    if result == "not_found":
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    if result == "revision_conflict":
        raise CodedError(409, "revision_conflict", CONFLICT_DETAIL)
    return _present(outcome["channel"], secret_readable=True)


def delete_channel(user: AuthenticatedUser, workspace_id: str, channel_id: str) -> None:
    _require_channel_owner(user, workspace_id)
    admin = get_admin_client()
    deleted = _database(repo.delete_channel, admin, workspace_id, channel_id)
    if not deleted:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
