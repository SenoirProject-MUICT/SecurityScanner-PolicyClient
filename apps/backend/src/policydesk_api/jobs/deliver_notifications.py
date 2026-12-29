"""Dispatch due scheduled announcements and deliver queued Slack/Discord messages (KAN-143)."""

from __future__ import annotations

from datetime import UTC, datetime

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.jobs import runtime
from policydesk_api.repositories import channel_deliveries as repo
from policydesk_api.services import announcements, channel_delivery

MAX_BATCHES_PER_RUN = 50
MAX_ANNOUNCEMENTS_PER_RUN = 100
MAX_EVENTS_ENQUEUED_PER_RUN = 200


def dispatch_due_announcements(now: datetime | None = None) -> int:
    """Start bell and channel delivery once for each announcement version that reached starts_at."""
    current = (now or datetime.now(UTC)).astimezone(UTC)
    admin = get_admin_client()
    due_rows = repo.list_due_announcements(
        admin, current.isoformat(), limit=MAX_ANNOUNCEMENTS_PER_RUN
    )
    dispatched = 0
    for row in due_rows:
        announcement_id = str(row["id"])
        version = int(row.get("version") or 1)
        if not repo.claim_announcement_dispatch(admin, announcement_id, version):
            continue
        actor_id = str(row.get("created_by") or "")
        announcements._notify_announcement(row, actor_id=actor_id, now=current)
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
