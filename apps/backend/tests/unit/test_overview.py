"""Unit tests for Overview date rules, DST bounds, grouping, saved scanner status, and migration contract."""

from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from fastapi import HTTPException

from policydesk_api.schemas.overview import (
    OverviewDates,
    OverviewNow,
)
from policydesk_api.services import overview as service
from policydesk_api.services import scanner_status

MIGRATION = (
    Path(__file__).parents[2] / "supabase" / "migrations" / "20270115000000_overview_numbers.sql"
)


# --- date & time zone validation ---


@pytest.mark.parametrize(
    ("from_str", "to_str", "tz"),
    [
        ("2026-11-23", "2026-12-11", "UTC"),
        ("2026-12-11", "2026-12-11", "Asia/Bangkok"),
        ("2026-01-01", "2026-12-31", "America/New_York"),  # 365 days
        ("2024-01-01", "2024-12-31", "Europe/London"),  # 366 days (leap year)
    ],
)
def test_valid_date_ranges_parse(from_str, to_str, tz):
    parsed = service.parse_date_range(from_str, to_str, tz)
    assert parsed.from_date == date.fromisoformat(from_str)
    assert parsed.to_date == date.fromisoformat(to_str)
    assert parsed.time_zone == tz


@pytest.mark.parametrize(
    ("from_str", "to_str", "tz", "expected_text"),
    [
        ("2026-12-12", "2026-12-11", "UTC", "on or after"),
        ("2025-01-01", "2026-01-02", "UTC", "366 days"),  # 367 days
        ("2026-02-30", "2026-03-01", "UTC", "YYYY-MM-DD"),
        ("2026-12-01", "2026-13-01", "UTC", "YYYY-MM-DD"),
        ("2026-12-01T00:00:00Z", "2026-12-02", "UTC", "YYYY-MM-DD"),
        ("2026-12-01", "2026-12-02", "Not/A_Zone", "time zone"),
        ("2026-12-01", "2026-12-02", "GMT+99", "time zone"),
        ("2026-12-01", "2026-12-02", "../../etc/passwd", "time zone"),
        ("2026-12-01", "2026-12-02", "", "time zone"),
        ("2026-12-01", "2026-12-02", "UTC\x00", "time zone"),
        ("9999-12-31", "9999-12-31", "UTC", "2000 and 2100"),
        ("0001-01-01", "0001-01-01", "Asia/Tokyo", "2000 and 2100"),
        ("1999-12-31", "2000-01-05", "UTC", "2000 and 2100"),
        ("2100-12-28", "2101-01-02", "UTC", "2000 and 2100"),
    ],
)
def test_invalid_date_ranges_are_refused(from_str, to_str, tz, expected_text):
    with pytest.raises(HTTPException) as exc:
        service.parse_date_range(from_str, to_str, tz)
    assert exc.value.status_code == 422
    assert expected_text.lower() in str(exc.value.detail).lower()


def test_year_bounds_allow_2000_and_2100_without_overflow():
    early = service.parse_date_range("2000-01-01", "2000-01-01", "Asia/Tokyo")
    late = service.parse_date_range("2100-12-31", "2100-12-31", "Pacific/Kiritimati")
    assert early.from_date == date(2000, 1, 1)
    assert late.to_date == date(2100, 12, 31)
    started = datetime(2020, 1, 1, tzinfo=UTC)
    assert service.build_range_plan(early, started).before_workspace_start is True
    assert service.build_range_plan(late, started).to_utc > datetime(2100, 12, 30, tzinfo=UTC)


def test_overview_rate_limit_applies_per_user_and_workspace_after_membership_check(monkeypatch):
    from types import SimpleNamespace

    from policydesk_api.core.config import get_settings
    from policydesk_api.core.rate_limit import get_overview_limiter

    monkeypatch.setenv("POLICYDESK_OVERVIEW_RATE_LIMIT", "2")
    get_settings.cache_clear()
    get_overview_limiter.cache_clear()

    def allow_member(_client, _ws, _uid):
        return {"role": "reviewer", "status": "active"}

    monkeypatch.setattr(service, "require_reviewer_or_above", allow_member)
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        service.repository,
        "fetch_overview_now",
        lambda *args, **kwargs: {
            "workspace_created_at": "2026-01-01T00:00:00Z",
            "repositories": [],
            "blocked_prs": {"count": 0, "items": []},
            "failed_prs": {"count": 0, "items": []},
            "policies_ending": {"count": 0, "items": []},
        },
    )
    monkeypatch.setattr(
        service.repository,
        "get_workspace_created_at",
        lambda *args, **kwargs: "2026-01-01T00:00:00Z",
    )
    monkeypatch.setattr(
        service.repository,
        "fetch_overview_dates",
        lambda *args, **kwargs: {
            "total": 0,
            "counts": {"allow": 0, "review": 0, "block": 0, "error": 0, "nothing_to_scan": 0},
            "untrusted_count": 0,
            "buckets": [],
            "recent": [],
            "previous": None,
            "policy_changes": [],
        },
    )

    user = SimpleNamespace(id="user-1", supabase=object())
    other_user = SimpleNamespace(id="user-2", supabase=object())

    # Two calls in the same workspace consume user-1's shared overview quota.
    service.get_overview_now(user, "ws-1")
    service.get_overview_dates(
        user, "ws-1", from_str="2026-12-01", to_str="2026-12-02", time_zone="UTC"
    )

    with pytest.raises(HTTPException) as exc_now:
        service.get_overview_now(user, "ws-1")
    assert exc_now.value.status_code == 429
    assert int(exc_now.value.headers["Retry-After"]) >= 1

    with pytest.raises(HTTPException) as exc_dates:
        service.get_overview_dates(
            user, "ws-1", from_str="2026-12-01", to_str="2026-12-02", time_zone="UTC"
        )
    assert exc_dates.value.status_code == 429
    assert int(exc_dates.value.headers["Retry-After"]) >= 1

    # Different user or different workspace is unaffected.
    service.get_overview_now(other_user, "ws-1")
    service.get_overview_now(user, "ws-2")

    # Non-member check runs before the limiter: a refused caller gets 403, not 429.
    def deny_member(_client, _ws, _uid):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(service, "require_reviewer_or_above", deny_member)
    with pytest.raises(HTTPException) as exc_forbidden:
        service.get_overview_now(user, "ws-1")
    assert exc_forbidden.value.status_code == 403

    get_settings.cache_clear()
    get_overview_limiter.cache_clear()


# --- grouping & previous period ---


@pytest.mark.parametrize(
    ("days", "expected_unit"),
    [
        (1, "hour"),
        (2, "day"),
        (31, "day"),
        (32, "week"),
        (183, "week"),
        (184, "month"),
        (366, "month"),
    ],
)
def test_grouping_unit_matches_plan(days, expected_unit):
    assert service.unit_for_days(days) == expected_unit


def test_previous_period_matches_plan_example():
    started = datetime(2026, 3, 12, 8, 0, tzinfo=UTC)
    plan = service.build_range_plan(
        service.parse_date_range("2026-11-23", "2026-12-11", "Asia/Bangkok"), started
    )
    assert plan.days == 19
    assert plan.unit == "day"
    assert plan.previous_from == date(2026, 11, 4)
    assert plan.previous_to == date(2026, 11, 22)
    assert plan.before_workspace_start is False
    assert plan.cut_at_workspace_start is False


def test_previous_period_none_for_single_day_and_before_workspace():
    started = datetime(2026, 3, 12, 8, 0, tzinfo=UTC)
    one_day = service.build_range_plan(
        service.parse_date_range("2026-12-11", "2026-12-11", "UTC"), started
    )
    assert one_day.unit == "hour"
    assert one_day.previous_from is None
    assert one_day.previous_to is None

    near_start = service.build_range_plan(
        service.parse_date_range("2026-03-15", "2026-03-24", "UTC"), started
    )
    # Previous 10 days would start 2026-03-05, before 2026-03-12.
    assert near_start.previous_from is None
    assert near_start.previous_to is None
    assert near_start.cut_at_workspace_start is False
    assert near_start.effective_from == date(2026, 3, 15)


def test_range_straddling_and_before_workspace_start():
    started = datetime(2026, 3, 12, 8, 0, tzinfo=UTC)
    straddling = service.build_range_plan(
        service.parse_date_range("2026-03-01", "2026-03-20", "UTC"), started
    )
    assert straddling.before_workspace_start is False
    assert straddling.cut_at_workspace_start is True
    assert straddling.effective_from == date(2026, 3, 12)
    assert straddling.previous_from is None

    entirely_before = service.build_range_plan(
        service.parse_date_range("2026-02-01", "2026-02-28", "UTC"), started
    )
    assert entirely_before.before_workspace_start is True
    assert entirely_before.cut_at_workspace_start is False
    assert entirely_before.effective_from is None
    assert entirely_before.previous_from is None


# --- DST / clock changes ---


def test_dst_day_bounds_are_23_and_25_hours():
    started = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
    # America/New_York spring forward: 2026-03-08 (23 hours)
    spring = service.build_range_plan(
        service.parse_date_range("2026-03-08", "2026-03-08", "America/New_York"), started
    )
    assert (spring.to_utc - spring.from_utc).total_seconds() == 23 * 3600
    assert spring.from_utc == datetime(2026, 3, 8, 5, 0, tzinfo=UTC)
    assert spring.to_utc == datetime(2026, 3, 9, 4, 0, tzinfo=UTC)

    # America/New_York fall back: 2026-11-01 (25 hours)
    fall = service.build_range_plan(
        service.parse_date_range("2026-11-01", "2026-11-01", "America/New_York"), started
    )
    assert (fall.to_utc - fall.from_utc).total_seconds() == 25 * 3600
    assert fall.from_utc == datetime(2026, 11, 1, 4, 0, tzinfo=UTC)
    assert fall.to_utc == datetime(2026, 11, 2, 5, 0, tzinfo=UTC)


def test_workspace_start_date_respects_time_zone():
    # 2026-03-11 20:00 UTC is 2026-03-12 03:00 in Asia/Bangkok.
    started = datetime(2026, 3, 11, 20, 0, tzinfo=UTC)
    bangkok = service.build_range_plan(
        service.parse_date_range("2026-03-12", "2026-03-12", "Asia/Bangkok"), started
    )
    assert bangkok.workspace_started_date == date(2026, 3, 12)
    utc = service.build_range_plan(
        service.parse_date_range("2026-03-12", "2026-03-12", "UTC"), started
    )
    assert utc.workspace_started_date == date(2026, 3, 11)


# --- bucket generation ---


def test_week_buckets_start_on_monday_and_clamp_edges():
    started = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
    # 2026-11-04 is Wednesday; 2026-12-10 is Thursday (37 days -> week).
    plan = service.build_range_plan(
        service.parse_date_range("2026-11-04", "2026-12-10", "UTC"), started
    )
    assert plan.unit == "week"
    buckets = service.empty_buckets(plan)
    assert buckets[0] == ("2026-11-04", "2026-11-08", None)
    assert buckets[1] == ("2026-11-09", "2026-11-15", None)
    assert date.fromisoformat(buckets[1][0]).weekday() == 0  # Monday
    assert buckets[-1] == ("2026-12-07", "2026-12-10", None)


def test_month_buckets_clamp_edges():
    started = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
    plan = service.build_range_plan(
        service.parse_date_range("2026-01-15", "2026-08-10", "UTC"), started
    )
    assert plan.unit == "month"
    buckets = service.empty_buckets(plan)
    assert buckets[0] == ("2026-01-15", "2026-01-31", None)
    assert buckets[1] == ("2026-02-01", "2026-02-28", None)
    assert buckets[-1] == ("2026-08-01", "2026-08-10", None)


def test_hour_buckets_cover_00_to_23():
    started = datetime(2026, 1, 1, 0, 0, tzinfo=UTC)
    plan = service.build_range_plan(
        service.parse_date_range("2026-12-11", "2026-12-11", "Asia/Bangkok"), started
    )
    buckets = service.empty_buckets(plan)
    assert len(buckets) == 24
    assert buckets[0] == ("2026-12-11T00:00", "2026-12-11T00:59", 0)
    assert buckets[23] == ("2026-12-11T23:00", "2026-12-11T23:59", 23)


# --- saved scanner status helper ---


def test_saved_status_never_calls_github():
    repo = {"id": "r1", "owner": "acme", "name": "skills"}
    assert (
        scanner_status.saved_status(
            connection_status="suspended",
            settings={},
            repo=repo,
            scanner_version=None,
            last_run=None,
            has_unscanned_skill=False,
            has_branch_only_run=False,
        ).status
        == "needs_attention"
    )
    waiting = scanner_status.saved_status(
        connection_status="active",
        settings={
            "detection_snapshot": {
                "status": "detected_waiting",
                "workflow_path": ".github/workflows/scan.yml",
                "pinned_sha": "a" * 40,
            }
        },
        repo=repo,
        scanner_version="1.2.3",
        last_run=None,
        has_unscanned_skill=False,
        has_branch_only_run=False,
    )
    assert waiting.status == "detected_waiting"
    assert waiting.scanner_version == "1.2.3"

    active = scanner_status.saved_status(
        connection_status="active",
        settings={
            "trust_default_branch_only": True,
            "detection_snapshot": {
                "status": "detected_waiting",
                "workflow_path": ".github/workflows/scan.yml",
            },
        },
        repo=repo,
        scanner_version="1.2.3",
        last_run={
            "provider_run_id": 10,
            "run_attempt": 1,
            "completed_at": "2026-12-20T10:00:00Z",
            "verdict": "allow",
            "is_current_trusted": True,
            "reasons": [],
            "analyzers": [],
            "record_verdict": "allow",
        },
        has_unscanned_skill=False,
        has_branch_only_run=False,
    )
    assert active.status == "active"

    # Branch-only workflow with no snapshot turns needs_attention.
    branch_only = scanner_status.saved_status(
        connection_status="active",
        settings={},
        repo=repo,
        scanner_version=None,
        last_run=None,
        has_unscanned_skill=False,
        has_branch_only_run=True,
    )
    assert branch_only.status == "needs_attention"
    assert branch_only.problems[0].code == "workflow_only_on_branch"


# --- schemas serialize "from" alias cleanly ---


def test_overview_dates_serializes_from_alias():
    payload = OverviewDates.model_validate(
        {
            "range": {
                "from": "2026-12-01",
                "to": "2026-12-07",
                "time_zone": "UTC",
                "days": 7,
                "unit": "day",
                "workspace_started_at": "2026-01-01T00:00:00Z",
                "workspace_started_date": "2026-01-01",
                "effective_from": "2026-12-01",
                "before_workspace_start": False,
                "cut_at_workspace_start": False,
                "previous": {"from": "2026-11-24", "to": "2026-11-30"},
            },
            "scans": {
                "total": 0,
                "counts": {"allow": 0, "review": 0, "block": 0, "error": 0, "nothing_to_scan": 0},
                "untrusted_count": 0,
                "buckets": [],
                "recent": [],
                "previous": None,
            },
            "important_changes": None,
            "policy_changes": [],
        }
    )
    dumped = payload.model_dump(by_alias=True)
    assert dumped["range"]["from"] == "2026-12-01"
    assert dumped["range"]["previous"]["from"] == "2026-11-24"
    assert dumped["important_changes"] is None


def test_overview_now_schema_allows_reviewer_nulls():
    payload = OverviewNow.model_validate(
        {
            "generated_at": "2026-12-28T00:00:00Z",
            "workspace_started_at": "2026-01-01T00:00:00Z",
            "audit_started_at": None,
            "time_zone": "UTC",
            "needs": {
                "reviews": None,
                "scanner": {"count": 0, "items": []},
                "blocked": {"count": 0, "items": []},
                "failed": {"count": 0, "items": []},
                "approve": None,
                "ending": {"count": 0, "items": []},
                "drafts": None,
                "invites": None,
            },
            "reviews_waiting": None,
            "repositories": [],
        }
    )
    assert payload.reviews_waiting is None
    assert payload.needs.invites is None


# --- migration SQL contract ---


def test_migration_is_read_only_service_only_with_fixed_search_path():
    sql = MIGRATION.read_text().lower()
    assert "scan_runs_workspace_completed_idx" in sql
    assert "create table" not in sql
    assert "security definer" not in sql
    assert sql.count("set search_path = ''") >= 2
    assert "grant execute on function public.overview_now" in sql
    assert "grant execute on function public.overview_dates" in sql
    assert "to authenticated" not in sql
    assert "to anon" not in sql
