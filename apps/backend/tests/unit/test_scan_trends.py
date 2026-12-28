"""Unit tests for Scan trends service validation, rate limiting, and role shaping."""

from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from policydesk_api.core.rate_limit import get_overview_limiter
from policydesk_api.services import scan_history


def _user():
    user = MagicMock()
    user.id = str(uuid4())
    user.supabase = MagicMock()
    return user


def _raw_trends_payload(*, include_reviews: bool = True):
    payload = {
        "total": 2,
        "counts": {"allow": 1, "review": 1, "block": 0, "error": 0, "nothing_to_scan": 0},
        "untrusted_count": 0,
        "buckets": [
            {
                "key": "2026-12-01",
                "total": 2,
                "counts": {"allow": 1, "review": 1, "block": 0, "error": 0, "nothing_to_scan": 0},
            }
        ],
        "recent": [],
        "previous": None,
        "severity": {
            "total": 3,
            "counts": {"critical": 0, "high": 1, "medium": 2, "low": 0, "info": 0},
            "buckets": [
                {
                    "key": "2026-12-01",
                    "total": 3,
                    "counts": {"critical": 0, "high": 1, "medium": 2, "low": 0, "info": 0},
                }
            ],
            "previous": None,
        },
        "risk_types": {
            "items": [
                {
                    "key": "prompt-injection",
                    "count": 2,
                    "finding_count": 3,
                    "previous_count": None,
                    "previous_finding_count": None,
                }
            ],
            "buckets": [{"key": "2026-12-01", "counts": {"prompt-injection": 2}}],
        },
        "repositories": [
            {
                "repository_id": str(uuid4()),
                "repository_name": "skills-repo",
                "disconnected": False,
                "total": 2,
                "counts": {"allow": 1, "review": 1, "block": 0, "error": 0, "nothing_to_scan": 0},
            }
        ],
    }
    if include_reviews:
        payload["reviews"] = {
            "total": 1,
            "counts": {"safe": 0, "open": 1, "risky": 0},
            "median_wait_seconds": None,
            "buckets": [
                {"key": "2026-12-01", "total": 1, "counts": {"safe": 0, "open": 1, "risky": 0}}
            ],
        }
    else:
        payload["reviews"] = None
    return payload


def test_scan_trends_omits_reviews_for_reviewer_defense_in_depth():
    ws = str(uuid4())
    user = _user()
    with (
        patch.object(scan_history, "require_reviewer_or_above", return_value={"role": "reviewer"}),
        patch.object(scan_history, "get_admin_client"),
        patch.object(
            scan_history.overview_repository,
            "get_workspace_created_at",
            return_value="2026-01-01T00:00:00+00:00",
        ),
        patch.object(
            scan_history.repository,
            "fetch_scan_trends",
            return_value=_raw_trends_payload(include_reviews=True),
        ) as fetch_mock,
    ):
        result = scan_history.scan_trends(
            user,
            ws,
            from_str="2026-12-01",
            to_str="2026-12-02",
            time_zone="UTC",
            repository_ids=None,
        )

    assert fetch_mock.call_args.kwargs["include_reviews"] is False
    assert result.reviews is None


def test_scan_trends_shares_overview_rate_limit(monkeypatch):
    get_overview_limiter.cache_clear()
    ws = str(uuid4())
    user = _user()

    settings = MagicMock(
        overview_rate_limit=1, overview_rate_window_seconds=60, rate_limit_max_tracked_keys=100
    )
    monkeypatch.setattr("policydesk_api.core.rate_limit.get_settings", lambda: settings)
    monkeypatch.setattr("policydesk_api.services.scan_history.get_settings", lambda: settings)

    with (
        patch.object(scan_history, "require_reviewer_or_above", return_value={"role": "owner"}),
        patch.object(scan_history, "get_admin_client"),
        patch.object(
            scan_history.overview_repository,
            "get_workspace_created_at",
            return_value="2026-01-01T00:00:00+00:00",
        ),
        patch.object(
            scan_history.repository,
            "fetch_scan_trends",
            return_value=_raw_trends_payload(),
        ),
    ):
        scan_history.scan_trends(
            user,
            ws,
            from_str="2026-12-01",
            to_str="2026-12-02",
            time_zone="UTC",
            repository_ids=None,
        )
        with pytest.raises(HTTPException) as exc:
            scan_history.scan_trends(
                user,
                ws,
                from_str="2026-12-01",
                to_str="2026-12-02",
                time_zone="UTC",
                repository_ids=None,
            )
    assert exc.value.status_code == 429
    assert "Retry-After" in exc.value.headers
    get_overview_limiter.cache_clear()


def test_scan_trends_deduplicates_repository_ids():
    ws = str(uuid4())
    repo_a = str(uuid4())
    repo_b = str(uuid4())
    user = _user()
    with (
        patch.object(scan_history, "require_reviewer_or_above", return_value={"role": "owner"}),
        patch.object(scan_history, "get_admin_client"),
        patch.object(
            scan_history.overview_repository,
            "get_workspace_created_at",
            return_value="2026-01-01T00:00:00+00:00",
        ),
        patch.object(
            scan_history.repository,
            "fetch_scan_trends",
            return_value=_raw_trends_payload(),
        ) as fetch_mock,
    ):
        result = scan_history.scan_trends(
            user,
            ws,
            from_str="2026-12-01",
            to_str="2026-12-02",
            time_zone="UTC",
            repository_ids=[repo_a, repo_b, repo_a],
        )

    assert fetch_mock.call_args.kwargs["repository_ids"] == [repo_a, repo_b]
    assert [str(r) for r in result.repository_ids] == [repo_a, repo_b]
