"""Send one reminder when an open security review has waited more than 24 hours (KAN-143)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.jobs import runtime
from policydesk_api.repositories import channel_deliveries as repo

EVENT_TYPE = "workspace.scan_review_overdue"
WAIT_THRESHOLD = timedelta(hours=24)
MAX_REVIEWS_PER_RUN = 200


def send_reminders(now: datetime | None = None) -> int:
    """Atomically emit the neutral event and personal bell notice per overdue open review."""
    current = (now or datetime.now(UTC)).astimezone(UTC)
    cutoff = (current - WAIT_THRESHOLD).isoformat()
    admin = get_admin_client()
    reviews = repo.list_overdue_reviews(admin, cutoff, limit=MAX_REVIEWS_PER_RUN)
    reminded = 0

    for review in reviews:
        review_id = str(review["id"])
        if repo.claim_overdue_review_reminder(admin, review_id):
            reminded += 1

    return reminded


def _work() -> int:
    send_reminders()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("scan_review_reminders", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("scan_review_reminders", main))
