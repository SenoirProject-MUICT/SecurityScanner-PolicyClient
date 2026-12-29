"""Deliver queued notification batches to Slack and Discord webhooks (KAN-143 / B4).

Follows the email delivery worker pattern:
- Claims one leased batch per channel from Postgres (`claim_channel_delivery_batch`).
- Re-checks each item right before sending (skipping decided reviews, closed PRs, disconnected
  repositories, ended announcements, or inactive policies).
- Sends strictly through `core/webhook_destination.py` (pinned public IP transport, TLS SNI,
  no redirects, strict timeouts, capped response reads).
- Retries transient errors after 1, 5, 15, 30 and 60 minutes (with jitter) and always honors
  `Retry-After` on 429 responses.
- Marks a channel `broken` on permanent errors (404/410/401/403, archived/deleted webhook,
  unreadable encrypted secret, invalid URL) or 24 hours of continuous failure, and notifies the
  workspace owner once per `webhook_version`.
- Never writes raw webhook URLs, tokens, or message bodies to logs or DB error fields.
"""

from __future__ import annotations

import logging
import math
import random
from datetime import UTC, datetime
from typing import Any

import httpx

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.webhook_destination import (
    WebhookDestinationError,
    WebhookSendResult,
    redact_webhook_url,
    send_webhook_json,
    validate_webhook_url,
)
from policydesk_api.repositories import channel_deliveries as repo
from policydesk_api.services import notification_channels, notifications, webhook_payloads

logger = logging.getLogger("policydesk.jobs.channel_delivery")

# One HTTP attempt has a 5s connect/read/write/pool timeout, well under the 60s lease.
LEASE_SECONDS = 60
# Retry waits after attempts 1, 2, 3, 4, and 5 (1m, 5m, 15m, 30m, 60m); attempt 6 is final.
RETRY_DELAYS: tuple[int, ...] = (60, 300, 900, 1800, 3600)
MAX_ERROR_CODE = 40
MAX_ERROR_DETAIL = 160

UNREADABLE_SECRET_REASON = "Saved address cannot be read. Replace the webhook URL."
INVALID_URL_REASON = "Saved address is no longer allowed. Replace the webhook URL."


def _safe_error_detail(text: str | None) -> str | None:
    if not text:
        return None
    redacted = redact_webhook_url(str(text)).strip()
    if not redacted:
        return None
    if len(redacted) <= MAX_ERROR_DETAIL:
        return redacted
    return redacted[: MAX_ERROR_DETAIL - 1].rstrip() + "…"


def _retry_delay_seconds(attempts: int, retry_after_seconds: float | None = None) -> int:
    idx = max(1, min(attempts, len(RETRY_DELAYS))) - 1
    base = RETRY_DELAYS[idx]
    jittered = round(base * random.uniform(0.8, 1.2))
    if retry_after_seconds is not None and math.isfinite(retry_after_seconds):
        return int(min(max(jittered, math.ceil(retry_after_seconds)), 3600))
    return int(min(max(jittered, 1), 3600))


def _is_repo_linked(admin: Any, repository_id: str | None) -> bool:
    if not repository_id:
        return True
    state = repo.get_repository_link_state(admin, repository_id)
    if state is None:
        return False
    return bool(state.get("is_linked")) and bool(state.get("connection_id"))


def _is_pr_open(admin: Any, repository_id: str | None, pr_number: Any) -> bool:
    if not repository_id or not isinstance(pr_number, int):
        return True
    state = repo.get_pull_request_state(admin, repository_id, pr_number)
    return state is None or state == "open"


def _is_announcement_active(row: dict | None, now: datetime) -> bool:
    if not row or row.get("ended_at") is not None:
        return False
    try:
        starts_at = datetime.fromisoformat(str(row["starts_at"]))
        ends_at = datetime.fromisoformat(str(row["ends_at"]))
    except (KeyError, ValueError):
        return False
    if starts_at.tzinfo is None:
        starts_at = starts_at.replace(tzinfo=UTC)
    if ends_at.tzinfo is None:
        ends_at = ends_at.replace(tzinfo=UTC)
    return starts_at <= now < ends_at


def _validate_item(admin: Any, item: dict) -> tuple[bool, dict | None]:
    """Re-check live DB state right before sending and return any validated announcement row."""
    event_type = str(item.get("event_type") or "")
    data = item.get("payload_data") or {}

    if event_type in {"workspace.scan_review_assigned", "workspace.scan_review_overdue"}:
        review_id = data.get("review_id")
        if not review_id:
            return False, None
        review = repo.get_review_state(admin, str(review_id))
        if review is None or review.get("decision") is not None or review.get("superseded_at"):
            return False, None
        repo_id = str(review.get("repository_id") or data.get("repository_id") or "") or None
        pr_number = (
            review.get("pr_number") if review.get("pr_number") is not None else data.get("number")
        )
        return _is_repo_linked(admin, repo_id) and _is_pr_open(admin, repo_id, pr_number), None

    if event_type == "workspace.scan_blocked":
        repo_id = str(data.get("repository_id") or "") or None
        return _is_repo_linked(admin, repo_id) and _is_pr_open(
            admin, repo_id, data.get("number")
        ), None

    if event_type == "workspace.policy_ending_soon":
        policy_id = data.get("policy_id")
        if not policy_id:
            return True, None
        policy = repo.get_policy_state(admin, str(policy_id))
        if policy is None or policy.get("status") != "active":
            return False, None
        expected_until = data.get("effective_until")
        if expected_until and policy.get("effective_until") != expected_until:
            return False, None
        return True, None

    if event_type in {"app.announcement", "workspace.announcement"}:
        ann_id = data.get("announcement_id")
        if not ann_id:
            return False, None
        row = repo.get_active_announcement(admin, str(ann_id))
        if row is None or not _is_announcement_active(row, datetime.now(UTC)):
            return False, None
        expected_version = data.get("announcement_version")
        if expected_version is not None and int(row.get("version") or 0) != int(expected_version):
            return False, None
        if event_type == "workspace.announcement":
            if not row.get("workspace_id"):
                return False, None
        elif row.get("workspace_id") is not None:
            return False, None
        return True, row

    return True, None


def _is_item_still_valid(admin: Any, item: dict) -> bool:
    valid, _ = _validate_item(admin, item)
    return valid


def _notify_channel_broken(admin: Any, channel: dict, reason: str) -> None:
    """Tell the workspace owner once per webhook_version when a channel stops working."""
    workspace_id = str(channel["workspace_id"])
    channel_id = str(channel["id"])
    version = int(channel.get("webhook_version") or 1)
    service_name = "Slack" if channel.get("provider") == "slack" else "Discord"
    label = str(channel.get("label") or "channel").lstrip("#")
    owner_ids = repo.list_workspace_owner_ids(admin, workspace_id)
    if not owner_ids:
        return
    notifications.notify_many(
        owner_ids,
        "workspace.channel_broken",
        {"channel": label, "service": service_name},
        workspace_id=workspace_id,
        dedupe_key=f"channel-broken:{channel_id}:v{version}",
        link=f"/{workspace_id}/workspace-management?section=integrations",
    )


def _format_batch(
    channel: dict,
    mode: str,
    items: list[dict],
    *,
    hide_names: bool,
    announcement_row: dict | None = None,
) -> dict[str, Any]:
    provider = str(channel["provider"])
    if (
        len(items) == 1
        and items[0].get("event_type") in {"app.announcement", "workspace.announcement"}
        and announcement_row
    ):
        scope = (
            "workspace" if items[0].get("event_type") == "workspace.announcement" else "platform"
        )
        return webhook_payloads.format_announcement_payload(
            provider,
            level=str(announcement_row.get("level") or "normal"),
            author_name=str(announcement_row.get("created_by_name") or ""),
            headline=str(announcement_row.get("headline") or ""),
            details=str(announcement_row.get("details") or ""),
            hide_names=hide_names,
            scope=scope,
        )
    event_type = str(items[0]["event_type"]) if mode != "summary" else None
    return webhook_payloads.format_event_batch_payload(
        provider, mode, event_type, items, hide_names=hide_names
    )


def deliver_next(*, transport: httpx.BaseTransport | None = None) -> bool:
    """Claim and deliver the next due batch. Returns False when nothing is due."""
    admin = get_admin_client()
    batch = repo.claim_batch(admin, LEASE_SECONDS)
    if batch is None:
        return False

    channel = batch["channel"]
    channel_id = str(channel["id"])
    provider = str(channel["provider"])
    webhook_version = int(channel["webhook_version"])
    lease_token = str(batch["lease_token"])
    mode = str(batch["mode"])
    items = list(batch.get("items") or [])
    if not items:
        return False

    # Re-check each item right before sending and keep any validated announcement row so formatting
    # never issues a second read that could race a subsequent edit or reconfirmation.
    active_items: list[dict] = []
    stale_ids: list[str] = []
    announcement_rows: dict[str, dict] = {}
    channel_workspace_id = str(channel["workspace_id"])
    for item in items:
        valid, ann_row = _validate_item(admin, item)
        if valid and item.get("event_type") == "workspace.announcement" and ann_row is not None:
            allowed_channels = {str(cid) for cid in (ann_row.get("channel_ids") or [])}
            valid = (
                str(ann_row.get("workspace_id") or "") == channel_workspace_id
                and channel_id in allowed_channels
            )
        if valid:
            active_items.append(item)
            if ann_row is not None:
                announcement_rows[str(item["id"])] = ann_row
        else:
            stale_ids.append(str(item["id"]))

    if not active_items:
        repo.finish_batch(
            admin,
            delivery_ids=stale_ids,
            channel_id=channel_id,
            webhook_version=webhook_version,
            lease_token=lease_token,
            outcome="cancelled",
            error_code="no_longer_relevant",
            error_detail="Skipped because this item is no longer active.",
        )
        logger.info(
            "delivery_group=%s channel=%s provider=%s outcome=cancelled count=%s",
            batch.get("delivery_group_id"),
            channel_id,
            provider,
            len(stale_ids),
        )
        return True

    if stale_ids:
        repo.cancel_items(admin, stale_ids, lease_token, "no_longer_relevant")

    # Fetch the encrypted secret and current settings atomically, bound to the claimed version.
    target_row = repo.get_delivery_target(admin, channel_id, webhook_version)
    if (
        not target_row
        or target_row.get("status") != "active"
        or bool(target_row.get("paused"))
        or int(target_row.get("webhook_version") or 0) != webhook_version
    ):
        remaining_ids = [str(item["id"]) for item in active_items]
        repo.finish_batch(
            admin,
            delivery_ids=remaining_ids,
            channel_id=channel_id,
            webhook_version=webhook_version,
            lease_token=lease_token,
            outcome="cancelled",
            error_code="channel_disabled",
            error_detail="Channel was paused, changed, or turned off this message.",
        )
        logger.info(
            "delivery_group=%s channel=%s provider=%s outcome=cancelled code=channel_disabled",
            batch.get("delivery_group_id"),
            channel_id,
            provider,
        )
        return True

    current_enabled = set(target_row.get("enabled_events") or ())
    current_hide_names = bool(target_row.get("hide_names"))
    disabled_ids = [
        str(item["id"])
        for item in active_items
        if str(item.get("event_type") or "") != "workspace.announcement"
        and str(item.get("event_type") or "") not in current_enabled
    ]
    if disabled_ids:
        active_items = [item for item in active_items if str(item["id"]) not in set(disabled_ids)]
        if not active_items:
            repo.finish_batch(
                admin,
                delivery_ids=disabled_ids,
                channel_id=channel_id,
                webhook_version=webhook_version,
                lease_token=lease_token,
                outcome="cancelled",
                error_code="channel_disabled",
                error_detail="Channel turned off this message.",
            )
            return True
        repo.cancel_items(admin, disabled_ids, lease_token, "channel_disabled")

    delivery_ids = [str(item["id"]) for item in active_items]
    attempts = max(int(item.get("attempts") or 1) for item in active_items)

    ciphertext = target_row.get("webhook_url_ciphertext")
    raw_url = notification_channels.decrypt_webhook_url(ciphertext) if ciphertext else None
    if raw_url is None:
        _record_permanent_failure(
            admin,
            batch=batch,
            channel=channel,
            delivery_ids=delivery_ids,
            lease_token=lease_token,
            code="encryption_key_changed",
            detail=UNREADABLE_SECRET_REASON,
        )
        return True

    try:
        target = validate_webhook_url(provider, raw_url)
    except WebhookDestinationError:
        _record_permanent_failure(
            admin,
            batch=batch,
            channel=channel,
            delivery_ids=delivery_ids,
            lease_token=lease_token,
            code="webhook_url_invalid",
            detail=INVALID_URL_REASON,
        )
        return True

    ann_row = announcement_rows.get(str(active_items[0]["id"])) if len(active_items) == 1 else None
    payload = _format_batch(
        channel,
        mode,
        active_items,
        hide_names=current_hide_names,
        announcement_row=ann_row,
    )
    try:
        result = send_webhook_json(target, payload, transport=transport)
    except Exception as error:
        logger.error(
            "delivery_group=%s channel=%s provider=%s outcome=unexpected_error error_type=%s",
            batch.get("delivery_group_id"),
            channel_id,
            provider,
            type(error).__name__,
        )
        result = WebhookSendResult(
            ok=False,
            status="failed",
            error_code="network_error",
            error_detail="Could not reach the webhook server. Try again shortly.",
            permanent=False,
        )

    if result.ok:
        res = repo.finish_batch(
            admin,
            delivery_ids=delivery_ids,
            channel_id=channel_id,
            webhook_version=webhook_version,
            lease_token=lease_token,
            outcome="sent",
            retry_after_seconds=1,
        )
        logger.info(
            "delivery_group=%s channel=%s provider=%s mode=%s count=%s attempt=%s outcome=%s",
            batch.get("delivery_group_id"),
            channel_id,
            provider,
            mode,
            len(delivery_ids),
            attempts,
            res.get("result", "sent"),
        )
        return True

    safe_code = (result.error_code or "delivery_failed")[:MAX_ERROR_CODE]
    safe_detail = _safe_error_detail(result.error_detail) or "The webhook rejected the message."

    if result.permanent:
        _record_permanent_failure(
            admin,
            batch=batch,
            channel=channel,
            delivery_ids=delivery_ids,
            lease_token=lease_token,
            code=safe_code,
            detail=safe_detail,
        )
        return True

    delay = _retry_delay_seconds(attempts, result.retry_after_seconds)
    spacing = (
        int(min(max(math.ceil(result.retry_after_seconds), 1), 3600))
        if result.retry_after_seconds is not None and math.isfinite(result.retry_after_seconds)
        else 1
    )
    res = repo.finish_batch(
        admin,
        delivery_ids=delivery_ids,
        channel_id=channel_id,
        webhook_version=webhook_version,
        lease_token=lease_token,
        outcome="retry",
        error_code=safe_code,
        error_detail=safe_detail,
        delay_seconds=delay,
        retry_after_seconds=spacing,
    )
    if res.get("became_broken"):
        _notify_channel_broken(
            admin,
            channel,
            "No messages got through for 24 hours. Check this channel and try again.",
        )
    logger.info(
        "delivery_group=%s channel=%s provider=%s mode=%s attempt=%s outcome=%s code=%s",
        batch.get("delivery_group_id"),
        channel_id,
        provider,
        mode,
        attempts,
        res.get("result", "queued"),
        safe_code,
    )
    return True


def _record_permanent_failure(
    admin: Any,
    *,
    batch: dict,
    channel: dict,
    delivery_ids: list[str],
    lease_token: str,
    code: str,
    detail: str,
) -> None:
    safe_detail = _safe_error_detail(detail) or "This webhook address stopped working."
    res = repo.finish_batch(
        admin,
        delivery_ids=delivery_ids,
        channel_id=str(channel["id"]),
        webhook_version=int(channel["webhook_version"]),
        lease_token=lease_token,
        outcome="permanent_failure",
        error_code=code[:MAX_ERROR_CODE],
        error_detail=safe_detail,
    )
    if res.get("became_broken"):
        _notify_channel_broken(admin, channel, safe_detail)
    logger.info(
        "delivery_group=%s channel=%s provider=%s outcome=permanent_failure code=%s",
        batch.get("delivery_group_id"),
        channel["id"],
        channel["provider"],
        code[:MAX_ERROR_CODE],
    )
