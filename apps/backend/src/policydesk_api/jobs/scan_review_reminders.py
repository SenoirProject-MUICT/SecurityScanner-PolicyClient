"""Send one reminder when an open security review has waited more than 24 hours (KAN-143)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.jobs import runtime
from policydesk_api.repositories import channel_deliveries as repo
from policydesk_api.services import notifications

EVENT_TYPE = "workspace.scan_review_overdue"
WAIT_THRESHOLD = timedelta(hours=24)
MAX_REVIEWS_PER_RUN = 200


def send_reminders(now: datetime | None = None) -> int:
    """Emit one neutral event and personal bell notice per overdue open review."""
    current = (now or datetime.now(UTC)).astimezone(UTC)
    cutoff = (current - WAIT_THRESHOLD).isoformat()
    admin = get_admin_client()
    reviews = repo.list_overdue_reviews(admin, cutoff, limit=MAX_REVIEWS_PER_RUN)
    reminded = 0

    for review in reviews:
        review_id = str(review["id"])
        workspace_id = str(review["workspace_id"])
        repository_id = str(review["repository_id"])
        repo_name = str(review.get("repository") or "")
        pr_number = review.get("pr_number")
        assignee_id = review.get("assignee_id")
        dedupe_key = f"scan-review-overdue:{review_id}"
        link = f"/{workspace_id}/security-reviews/{review_id}"
        data: dict[str, object] = {
            "review_id": review_id,
            "repository_id": repository_id,
            "repository": repo_name,
        }
        if isinstance(pr_number, int):
            data["number"] = pr_number

        event_id = notifications.record_event(
            EVENT_TYPE,
            workspace_id=workspace_id,
            subject_type="scan_review",
            subject_id=review_id,
            link=link,
            data=data,
            dedupe_key=dedupe_key,
        )
        if not event_id:
            continue

        if assignee_id:
            notifications.notify(
                str(assignee_id),
                EVENT_TYPE,
                data,
                workspace_id=workspace_id,
                dedupe_key=dedupe_key,
                link=link,
                event_id=event_id,
            )
        reminded += 1

    return reminded


def _work() -> int:
    send_reminders()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("scan_review_reminders", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("scan_review_reminders", main))
