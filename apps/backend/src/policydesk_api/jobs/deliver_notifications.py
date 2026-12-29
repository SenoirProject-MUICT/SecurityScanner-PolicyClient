"""Dispatch due scheduled announcements and deliver queued Slack/Discord messages (KAN-143)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.jobs import runtime
from policydesk_api.repositories import channel_deliveries as repo
from policydesk_api.services import announcements, channel_delivery

logger = logging.getLogger("policydesk.jobs.deliver_notifications")

MAX_BATCHES_PER_RUN = 50
MAX_ANNOUNCEMENTS_PER_RUN = 100
MAX_EVENTS_ENQUEUED_PER_RUN = 200
DISPATCH_LEASE_SECONDS = 300


def dispatch_due_announcements(now: datetime | None = None) -> int:
    """Start bell and channel delivery once for each announcement version that reached starts_at.

    Uses an expiring lease and marks completion only after dispatch succeeds, so worker crashes or
    transient database errors are retried cleanly using existing dedupe keys.
    """
    current = (now or datetime.now(UTC)).astimezone(UTC)
    admin = get_admin_client()
    due_rows = repo.list_due_announcements(
        admin, current.isoformat(), limit=MAX_ANNOUNCEMENTS_PER_RUN
    )
    dispatched = 0
    for row in due_rows:
        announcement_id = str(row["id"])
        version = int(row.get("version") or 1)
        claimed = repo.claim_announcement_dispatch(
            admin, announcement_id, version, lease_seconds=DISPATCH_LEASE_SECONDS
        )
        if not claimed:
            continue
        lease_token = str(claimed["lease_token"])
        live_row = claimed.get("announcement")
        if not isinstance(live_row, dict):
            repo.release_announcement_dispatch(admin, announcement_id, version, lease_token)
            continue
        raw_now = claimed.get("now")
        claimed_now = datetime.fromisoformat(str(raw_now)) if raw_now else current
        if claimed_now.tzinfo is None:
            claimed_now = claimed_now.replace(tzinfo=UTC)
        actor_id = str(live_row.get("created_by") or "")
        try:
            announcements._notify_announcement(
                live_row, actor_id=actor_id, now=claimed_now, raise_on_error=True
            )
        except Exception as error:
            logger.warning(
                "announcement=%s version=%s outcome=dispatch_failed error_type=%s",
                announcement_id,
                version,
                type(error).__name__,
            )
            try:
                repo.release_announcement_dispatch(admin, announcement_id, version, lease_token)
            except Exception as release_error:
                logger.warning(
                    "announcement=%s version=%s outcome=lease_release_failed error_type=%s",
                    announcement_id,
                    version,
                    type(release_error).__name__,
                )
            continue
        repo.complete_announcement_dispatch(admin, announcement_id, version, lease_token)
        dispatched += 1
    return dispatched


def run_once(now: datetime | None = None) -> dict[str, int]:
    """Run one delivery cycle: start due announcements, enqueue events, send batches, purge."""
    dispatched = dispatch_due_announcements(now=now)
    admin = get_admin_client()
    enqueued = repo.enqueue_deliveries(admin, limit=MAX_EVENTS_ENQUEUED_PER_RUN)
    sent_batches = 0
    while sent_batches < MAX_BATCHES_PER_RUN and channel_delivery.deliver_next():
        sent_batches += 1
    repo.purge(admin)
    return {"announcements": dispatched, "enqueued": enqueued, "batches": sent_batches}


def _work() -> int:
    run_once()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("deliver_notifications", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("deliver_notifications", main))
