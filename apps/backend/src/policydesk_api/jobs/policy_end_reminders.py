"""Send daily in-app reminders 14 days and 1 day before an active policy ends."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from policydesk_api.core.permissions import WRITE_ROLES
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.jobs import runtime
from policydesk_api.repositories import policies as policy_repo
from policydesk_api.repositories.memberships import get_membership_row
from policydesk_api.services import notifications
from policydesk_api.services.notification_catalogue import CATALOGUE

EVENT_TYPE = "workspace.policy_ending_soon"
# (milestone_days, accepted days remaining to cover missed runs after downtime)
REMINDER_WINDOWS: tuple[tuple[int, tuple[int, ...]], ...] = (
    (14, (14, 13, 12)),
    (1, (1, 0)),
)
TITLE_LIMIT = 140
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

ADMIN_BODY = CATALOGUE[EVENT_TYPE].body
AUTHOR_EDITOR_BODY = "You wrote this policy. Edit it to choose a new end date, or let it end."
AUTHOR_READONLY_BODY = "You wrote this policy. A security admin can choose a new end date."


def milestone_for(days_left: int) -> int | None:
    """Return the reminder milestone (14 or 1) if ``days_left`` falls in a catch-up window."""
    for milestone, offsets in REMINDER_WINDOWS:
        if days_left in offsets:
            return milestone
    return None


def format_end_date(value: date) -> str:
    """Format a date as e.g. '10 Jan 2027' without depending on OS locale or %-d."""
    return f"{value.day} {MONTHS[value.month - 1]} {value.year}"


def format_policy_name(name: str, end_label: str) -> str:
    """Collapse whitespace and keep the rendered title within the 140-character DB limit."""
    clean = " ".join((name or "").split()) or "Untitled policy"
    overhead = len(f"Policy ends {end_label}: “”")
    max_length = max(TITLE_LIMIT - overhead, 1)
    if len(clean) <= max_length:
        return clean
    return clean[: max_length - 1].rstrip() + "…"


def reminder_key(policy_id: str, effective_until: str, days_before: int) -> str:
    """Deduplication key unique per policy, end date and reminder milestone."""
    return f"policy-end:{policy_id}:{effective_until}:{days_before}"


def send_reminders(today: date | None = None) -> int:
    """Send due end-date reminders across all workspaces and return the rows written."""
    current_day = today or datetime.now(UTC).date()
    dates = sorted(
        {
            (current_day + timedelta(days=offset)).isoformat()
            for _, offsets in REMINDER_WINDOWS
            for offset in offsets
        }
    )
    admin = get_admin_client()
    rows = policy_repo.list_policies_ending_on(admin, dates)
    membership_cache: dict[tuple[str, str], dict | None] = {}
    sent = 0

    for row in rows:
        raw_end = row.get("effective_until")
        if not raw_end:
            continue
        end_date = date.fromisoformat(str(raw_end))
        milestone = milestone_for((end_date - current_day).days)
        if milestone is None:
            continue

        workspace_id = str(UUID(str(row["workspace_id"])))
        policy_id = str(UUID(str(row["id"])))
        effective_until = end_date.isoformat()
        end_label = format_end_date(end_date)
        data = {
            "policy_id": policy_id,
            "policy": format_policy_name(str(row.get("name") or ""), end_label),
            "end_date": end_label,
            "effective_until": effective_until,
            "days_before": milestone,
        }
        dedupe_key = reminder_key(policy_id, effective_until, milestone)
        event_id = notifications.record_event(
            EVENT_TYPE,
            workspace_id=workspace_id,
            subject_type="policy",
            subject_id=policy_id,
            link=f"/{workspace_id}/policies/{policy_id}",
            data=data,
            dedupe_key=dedupe_key,
        )

        excluded: set[str] = set()
        raw_author = row.get("owner_id")
        if raw_author:
            author_id = str(UUID(str(raw_author)))
            excluded.add(author_id)
            cache_key = (workspace_id, author_id)
            if cache_key not in membership_cache:
                membership_cache[cache_key] = get_membership_row(admin, workspace_id, author_id)
            membership = membership_cache[cache_key]
            if membership and membership.get("status") == "active":
                body = (
                    AUTHOR_EDITOR_BODY
                    if membership.get("role") in WRITE_ROLES
                    else AUTHOR_READONLY_BODY
                )
                if notifications.notify(
                    author_id,
                    EVENT_TYPE,
                    data,
                    workspace_id=workspace_id,
                    dedupe_key=dedupe_key,
                    body=body,
                    event_id=event_id,
                ):
                    sent += 1

        sent += notifications.notify_workspace(
            workspace_id,
            EVENT_TYPE,
            data=data,
            dedupe_key=dedupe_key,
            exclude_user_ids=excluded,
            event_id=event_id,
        )

    return sent


def _work() -> int:
    send_reminders()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("policy_end_reminders", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("policy_end_reminders", main))
