"""Overview numbers service: current workspace attention snapshot and date-scoped scan counts.

Both calls verify active workspace membership first and omit every section the caller's role may
not read. Neither call waits on GitHub: scanner status comes from the last saved snapshot.
"""

import calendar
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, available_timezones

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import (
    OWNER,
    WRITE_ROLES,
    require_reviewer_or_above,
)
from policydesk_api.core.rate_limit import get_overview_limiter, reserve
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.validation import parse_iso_date, reject_nul_bytes
from policydesk_api.repositories import overview as repository
from policydesk_api.schemas.overview import (
    ApproveNeed,
    BucketUnit,
    DateSpan,
    DraftNeed,
    EndingNeed,
    ImportantChangesBlock,
    InviteNeed,
    InviteNeedItem,
    OverviewDates,
    OverviewNeeds,
    OverviewNow,
    OverviewRangeInfo,
    OverviewRepository,
    OverviewScans,
    PolicyChangeItem,
    PreviousScanTotals,
    PullRequestNeed,
    ReviewsNeed,
    ReviewsWaiting,
    ScanBucket,
    ScannerNeed,
    ScannerNeedItem,
    SeverityTotals,
    VerdictCounts,
)
from policydesk_api.services import scanner_status

MAX_RANGE_DAYS = 366
MIN_YEAR = 2000
MAX_YEAR = 2100
MAX_TIME_ZONE_LENGTH = 100
_VALID_TIME_ZONES = available_timezones()
_REPO_SORT_ORDER = {
    "needs_attention": 0,
    "active": 1,
    "detected_waiting": 2,
    "not_set_up": 3,
}


@dataclass(frozen=True)
class ParsedDateRange:
    from_date: date
    to_date: date
    time_zone: str
    tz: ZoneInfo

    @property
    def days(self) -> int:
        return (self.to_date - self.from_date).days + 1


@dataclass(frozen=True)
class RangePlan:
    parsed: ParsedDateRange
    unit: BucketUnit
    workspace_started_at: datetime
    workspace_started_date: date
    effective_from: date | None
    before_workspace_start: bool
    cut_at_workspace_start: bool
    from_utc: datetime
    to_utc: datetime
    previous_from: date | None
    previous_to: date | None
    previous_from_utc: datetime | None
    previous_to_utc: datetime | None

    @property
    def days(self) -> int:
        return self.parsed.days


def validate_time_zone(value: str) -> ZoneInfo:
    """Validate an IANA time zone name against the system's tz database."""
    try:
        reject_nul_bytes(value)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="Choose a valid time zone name.") from error
    if not value or len(value) > MAX_TIME_ZONE_LENGTH or value not in _VALID_TIME_ZONES:
        raise HTTPException(status_code=422, detail="Choose a valid time zone name.")
    return ZoneInfo(value)


def _parse_required_date(value: str, label: str) -> date:
    try:
        reject_nul_bytes(value)
        cleaned = parse_iso_date(value)
    except ValueError as error:
        raise HTTPException(
            status_code=422, detail=f"Enter a valid {label} date in YYYY-MM-DD format."
        ) from error
    if cleaned is None:
        raise HTTPException(
            status_code=422, detail=f"Enter a valid {label} date in YYYY-MM-DD format."
        )
    return date.fromisoformat(cleaned)


def parse_date_range(from_str: str, to_str: str, time_zone: str) -> ParsedDateRange:
    """Validate `from`, `to`, and `time_zone` query parameters."""
    from_date = _parse_required_date(from_str, "from")
    to_date = _parse_required_date(to_str, "to")
    tz = validate_time_zone(time_zone)
    if not (MIN_YEAR <= from_date.year <= MAX_YEAR) or not (MIN_YEAR <= to_date.year <= MAX_YEAR):
        raise HTTPException(
            status_code=422, detail=f"Choose dates between {MIN_YEAR} and {MAX_YEAR}."
        )
    if to_date < from_date:
        raise HTTPException(
            status_code=422, detail="Choose an end date on or after the start date."
        )
    days = (to_date - from_date).days + 1
    if days > MAX_RANGE_DAYS:
        raise HTTPException(
            status_code=422, detail=f"Choose at most {MAX_RANGE_DAYS} days at a time."
        )
    return ParsedDateRange(from_date=from_date, to_date=to_date, time_zone=time_zone, tz=tz)


def unit_for_days(days: int) -> BucketUnit:
    if days <= 1:
        return "hour"
    if days <= 31:
        return "day"
    if days <= 183:
        return "week"
    return "month"


def _local_day_start_utc(day: date, tz: ZoneInfo) -> datetime:
    # fold=0 matches PostgreSQL `timestamp AT TIME ZONE tz` for ambiguous midnight transitions.
    return datetime(day.year, day.month, day.day, 0, 0, 0, fold=0, tzinfo=tz).astimezone(UTC)


def build_range_plan(parsed: ParsedDateRange, workspace_started_at: datetime) -> RangePlan:
    started_utc = workspace_started_at.astimezone(UTC)
    workspace_started_date = started_utc.astimezone(parsed.tz).date()
    unit = unit_for_days(parsed.days)

    before_workspace_start = parsed.to_date < workspace_started_date
    cut_at_workspace_start = (
        not before_workspace_start and parsed.from_date < workspace_started_date
    )
    effective_from: date | None = None
    if not before_workspace_start:
        effective_from = workspace_started_date if cut_at_workspace_start else parsed.from_date

    # Query bounds cover [from_date 00:00 local, (to_date + 1) 00:00 local) so DST days are 23h or 25h.
    from_utc = _local_day_start_utc(effective_from or parsed.from_date, parsed.tz)
    to_utc = _local_day_start_utc(parsed.to_date + timedelta(days=1), parsed.tz)

    previous_from: date | None = None
    previous_to: date | None = None
    previous_from_utc: datetime | None = None
    previous_to_utc: datetime | None = None
    if parsed.days > 1 and not before_workspace_start and not cut_at_workspace_start:
        candidate_from = parsed.from_date - timedelta(days=parsed.days)
        candidate_to = parsed.from_date - timedelta(days=1)
        if candidate_from >= workspace_started_date:
            previous_from = candidate_from
            previous_to = candidate_to
            previous_from_utc = _local_day_start_utc(candidate_from, parsed.tz)
            previous_to_utc = _local_day_start_utc(parsed.from_date, parsed.tz)

    return RangePlan(
        parsed=parsed,
        unit=unit,
        workspace_started_at=started_utc,
        workspace_started_date=workspace_started_date,
        effective_from=effective_from,
        before_workspace_start=before_workspace_start,
        cut_at_workspace_start=cut_at_workspace_start,
        from_utc=from_utc,
        to_utc=to_utc,
        previous_from=previous_from,
        previous_to=previous_to,
        previous_from_utc=previous_from_utc,
        previous_to_utc=previous_to_utc,
    )


def empty_buckets(plan: RangePlan) -> list[tuple[str, str, int | None]]:
    """Generate ordered (start, end, hour) tuples covering the effective range."""
    if plan.effective_from is None:
        return []
    if plan.unit == "hour":
        day_str = plan.effective_from.isoformat()
        return [
            (f"{day_str}T{hour:02d}:00", f"{day_str}T{hour:02d}:59", hour) for hour in range(24)
        ]

    result: list[tuple[str, str, int | None]] = []
    cursor = plan.effective_from
    end_limit = plan.parsed.to_date
    while cursor <= end_limit:
        if plan.unit == "day":
            bucket_end = cursor
        elif plan.unit == "week":
            # Monday is weekday 0, Sunday is weekday 6.
            bucket_end = min(end_limit, cursor + timedelta(days=6 - cursor.weekday()))
        else:
            last_day = calendar.monthrange(cursor.year, cursor.month)[1]
            bucket_end = min(end_limit, date(cursor.year, cursor.month, last_day))
        result.append((cursor.isoformat(), bucket_end.isoformat(), None))
        cursor = bucket_end + timedelta(days=1)
    return result


def _bucket_lookup_key(unit: BucketUnit, start: str, hour: int | None) -> str:
    if unit == "hour":
        return str(hour)
    if unit == "day":
        return start
    parsed = date.fromisoformat(start)
    if unit == "week":
        monday = parsed - timedelta(days=parsed.weekday())
        return monday.isoformat()
    return date(parsed.year, parsed.month, 1).isoformat()


def _parse_timestamp(value: str | datetime) -> datetime:
    if isinstance(value, datetime):
        return value.astimezone(UTC)
    return datetime.fromisoformat(value).astimezone(UTC)


def _age_days(started: str | datetime | None, now: datetime) -> int | None:
    if started is None:
        return None
    seconds = max(0.0, (now - _parse_timestamp(started)).total_seconds())
    return int(seconds // 86400)


def _reserve_overview(workspace_id: str, user_id: str) -> None:
    reserve(
        get_overview_limiter(),
        f"{workspace_id}:{user_id}",
        get_settings().overview_rate_limit,
        "Too many Overview requests. Try again in a minute.",
    )


def get_overview_now(
    user: AuthenticatedUser, workspace_id: str, time_zone: str = "UTC"
) -> OverviewNow:
    membership = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    _reserve_overview(workspace_id, user.id)
    tz = validate_time_zone(time_zone)
    role = membership["role"]
    is_admin = role in WRITE_ROLES
    is_owner = role == OWNER

    now = datetime.now(UTC)
    today = now.astimezone(tz).date()

    raw = repository.fetch_overview_now(
        get_admin_client(),
        workspace_id,
        include_reviews=is_admin,
        include_admin_items=is_admin,
        include_invites=is_owner,
        today=today,
    )
    if not raw:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    repositories: list[OverviewRepository] = []
    scanner_need_items: list[ScannerNeedItem] = []
    scanner_need_count = 0

    for row in raw.get("repositories") or []:
        status = scanner_status.saved_status(
            connection_status=row.get("connection_status"),
            settings=row.get("settings") or {},
            repo=row,
            scanner_version=row.get("scanner_version"),
            last_run=row.get("last_run"),
            has_unscanned_skill=bool(row.get("has_unscanned_skill")),
            has_branch_only_run=bool(row.get("has_branch_only_run")),
        )
        if status.status == "needs_attention":
            scanner_need_count += 1
            if len(scanner_need_items) < 2:
                scanner_need_items.append(
                    ScannerNeedItem(
                        repository_id=row["id"],
                        repository_name=row["name"],
                        problem_code=status.problems[0].code if status.problems else None,
                    )
                )
        raw_findings = row.get("open_pr_findings")
        open_pr_findings: SeverityTotals | None = None
        if raw_findings is not None:
            open_pr_findings = SeverityTotals.model_validate(raw_findings)
        elif row.get("has_any_trusted_scan") or status.status == "active":
            open_pr_findings = SeverityTotals()

        repositories.append(
            OverviewRepository(
                id=row["id"],
                name=row["name"],
                full_name=row["full_name"],
                html_url=row["html_url"],
                default_branch=row.get("default_branch") or "",
                scanner=status,
                open_pr_findings=open_pr_findings,
            )
        )

    repositories.sort(
        key=lambda r: (_REPO_SORT_ORDER.get(r.scanner.status, 9), r.full_name.lower())
    )

    # Defense in depth: omit restricted blocks even if upstream data ever contained them.
    reviews_waiting: ReviewsWaiting | None = None
    reviews_need: ReviewsNeed | None = None
    if is_admin and raw.get("reviews_waiting") is not None:
        rw = raw["reviews_waiting"]
        oldest_at = rw.get("oldest_started_at")
        oldest_days = _age_days(oldest_at, now)
        reviews_waiting = ReviewsWaiting(
            total=rw["total"],
            oldest_started_at=oldest_at,
            oldest_days=oldest_days,
            buckets=rw["buckets"],
        )
        sample_raw = rw.get("sample")
        sample = (
            {
                "review_id": sample_raw["id"],
                "repository_id": sample_raw["repository_id"],
                "repository_name": sample_raw["repository_name"],
                "pr_number": sample_raw.get("pr_number"),
                "pr_title": sample_raw.get("pr_title"),
                "suggested_severity": sample_raw.get("suggested_severity"),
                "started_at": sample_raw["started_at"],
            }
            if sample_raw
            else None
        )
        reviews_need = ReviewsNeed.model_validate(
            {
                "count": rw["total"],
                "oldest_started_at": oldest_at,
                "oldest_days": oldest_days,
                "sample": sample,
            }
        )

    approve_need: ApproveNeed | None = None
    if is_admin and raw.get("policies_to_approve") is not None:
        pa = raw["policies_to_approve"]
        oldest_sub = pa.get("oldest_submitted_at")
        approve_need = ApproveNeed.model_validate(
            {
                "count": pa["count"],
                "oldest_submitted_at": oldest_sub,
                "oldest_days": _age_days(oldest_sub, now),
                "items": pa.get("items") or [],
            }
        )

    drafts_need: DraftNeed | None = None
    if is_admin and raw.get("policies_draft") is not None:
        drafts_need = DraftNeed.model_validate(raw["policies_draft"])

    invites_need: InviteNeed | None = None
    if is_owner and raw.get("pending_invites") is not None:
        pi = raw["pending_invites"]
        invites_need = InviteNeed(
            count=pi["count"],
            items=[
                InviteNeedItem(
                    id=item["id"],
                    email=item.get("email"),
                    created_at=item["created_at"],
                    age_days=_age_days(item["created_at"], now) or 0,
                )
                for item in (pi.get("items") or [])
            ],
        )

    audit_started_raw = (
        repository.get_audit_started_at(user.supabase, workspace_id) if is_admin else None
    )

    return OverviewNow(
        generated_at=now,
        workspace_started_at=_parse_timestamp(raw["workspace_created_at"]),
        audit_started_at=_parse_timestamp(audit_started_raw) if audit_started_raw else None,
        time_zone=time_zone,
        needs=OverviewNeeds(
            reviews=reviews_need,
            scanner=ScannerNeed(count=scanner_need_count, items=scanner_need_items),
            blocked=PullRequestNeed.model_validate(raw["blocked_prs"]),
            failed=PullRequestNeed.model_validate(raw["failed_prs"]),
            approve=approve_need,
            ending=EndingNeed.model_validate(raw["policies_ending"]),
            drafts=drafts_need,
            invites=invites_need,
        ),
        reviews_waiting=reviews_waiting,
        repositories=repositories,
    )


def get_overview_dates(
    user: AuthenticatedUser,
    workspace_id: str,
    *,
    from_str: str,
    to_str: str,
    time_zone: str,
) -> OverviewDates:
    membership = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    _reserve_overview(workspace_id, user.id)
    parsed = parse_date_range(from_str, to_str, time_zone)
    is_admin = membership["role"] in WRITE_ROLES

    admin = get_admin_client()
    created_at_raw = repository.get_workspace_created_at(admin, workspace_id)
    if not created_at_raw:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    plan = build_range_plan(parsed, _parse_timestamp(created_at_raw))

    raw = repository.fetch_overview_dates(
        admin,
        workspace_id,
        from_utc=plan.from_utc,
        to_utc=plan.to_utc,
        time_zone=parsed.time_zone,
        unit=plan.unit,
        prev_from_utc=plan.previous_from_utc,
        prev_to_utc=plan.previous_to_utc,
    )
    if not raw:
        raise HTTPException(status_code=404, detail="Workspace not found.")

    range_info = OverviewRangeInfo(
        from_date=parsed.from_date.isoformat(),
        to=parsed.to_date.isoformat(),
        time_zone=parsed.time_zone,
        days=plan.days,
        unit=plan.unit,
        workspace_started_at=plan.workspace_started_at,
        workspace_started_date=plan.workspace_started_date.isoformat(),
        effective_from=plan.effective_from.isoformat() if plan.effective_from else None,
        before_workspace_start=plan.before_workspace_start,
        cut_at_workspace_start=plan.cut_at_workspace_start,
        previous=DateSpan(from_date=plan.previous_from.isoformat(), to=plan.previous_to.isoformat())
        if plan.previous_from and plan.previous_to
        else None,
    )

    if plan.before_workspace_start:
        scans = OverviewScans(
            total=0,
            counts=VerdictCounts(),
            untrusted_count=0,
            buckets=[],
            recent=[],
            previous=None,
        )
    else:
        raw_by_key = {item["key"]: item for item in (raw.get("buckets") or [])}
        buckets = []
        for start, end, hour in empty_buckets(plan):
            key = _bucket_lookup_key(plan.unit, start, hour)
            hit = raw_by_key.get(key)
            buckets.append(
                ScanBucket(
                    start=start,
                    end=end,
                    hour=hour,
                    total=hit["total"] if hit else 0,
                    counts=VerdictCounts.model_validate(hit["counts"]) if hit else VerdictCounts(),
                )
            )

        previous: PreviousScanTotals | None = None
        if plan.previous_from and plan.previous_to and raw.get("previous") is not None:
            prev_raw = raw["previous"]
            previous = PreviousScanTotals(
                from_date=plan.previous_from.isoformat(),
                to=plan.previous_to.isoformat(),
                total=prev_raw["total"],
                counts=VerdictCounts.model_validate(prev_raw["counts"]),
                untrusted_count=prev_raw["untrusted_count"],
            )

        scans = OverviewScans(
            total=raw["total"],
            counts=VerdictCounts.model_validate(raw["counts"]),
            untrusted_count=raw["untrusted_count"],
            buckets=buckets,
            recent=raw.get("recent") or [],
            previous=previous,
        )

    important_changes: ImportantChangesBlock | None = None
    if is_admin:
        audit_started_raw = repository.get_audit_started_at(user.supabase, workspace_id)
        audit_started_at = _parse_timestamp(audit_started_raw) if audit_started_raw else None
        kept_since_date = (
            audit_started_at.astimezone(parsed.tz).date() if audit_started_at else None
        )
        not_kept_in_range = plan.before_workspace_start or (
            kept_since_date is not None and parsed.to_date < kept_since_date
        )
        partially_kept = (
            not not_kept_in_range
            and kept_since_date is not None
            and parsed.from_date < kept_since_date
        )
        audit_items = (
            []
            if plan.before_workspace_start
            else repository.list_important_audit_changes(
                user.supabase,
                workspace_id,
                from_utc=plan.from_utc,
                to_utc=plan.to_utc,
                limit=4,
            )
        )
        important_changes = ImportantChangesBlock(
            audit_started_at=audit_started_at,
            kept_since_date=kept_since_date.isoformat() if kept_since_date else None,
            not_kept_in_range=not_kept_in_range,
            partially_kept=partially_kept,
            items=audit_items,
        )

    policy_changes = (
        []
        if plan.before_workspace_start
        else [PolicyChangeItem.model_validate(item) for item in (raw.get("policy_changes") or [])]
    )

    return OverviewDates(
        range=range_info,
        scans=scans,
        important_changes=important_changes,
        policy_changes=policy_changes,
    )
