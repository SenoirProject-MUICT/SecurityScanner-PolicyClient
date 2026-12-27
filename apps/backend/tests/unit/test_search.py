"""Unit tests for search parsing, escaping, ranking, permissions, and rate limiting."""

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import AuthenticatedUser, get_current_user
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import NOT_A_MEMBER, OWNER, REVIEWER, SECURITY_ADMIN
from policydesk_api.main import app


def _pr_row(
    *,
    number: int,
    title: str,
    updated_at: str = "2026-12-27T10:00:00+00:00",
    row_id: str | None = None,
    state: str = "open",
    is_draft: bool = False,
    repo_name: str = "org/app",
    repo_id: str | None = None,
) -> dict:
    return {
        "id": row_id or str(uuid4()),
        "repository_id": repo_id or str(uuid4()),
        "number": number,
        "title": title,
        "state": state,
        "is_draft": is_draft,
        "provider_updated_at": updated_at,
        "repositories": {"full_name": repo_name},
    }


def _review_row(
    *,
    pr_number: int | None,
    live_title: str | None = None,
    stored_title: str | None = None,
    created_at: str = "2026-12-27T10:00:00+00:00",
    row_id: str | None = None,
    decision: str | None = None,
    severity: str | None = None,
    suggested_severity: str | None = "high",
    superseded_at: str | None = None,
    disconnected_at: str | None = None,
    repo_name: str = "org/app",
    repo_id: str | None = None,
) -> dict:
    return {
        "id": row_id or str(uuid4()),
        "repository_id": repo_id or str(uuid4()),
        "pr_number": pr_number,
        "pr_title": stored_title,
        "decision": decision,
        "severity": severity,
        "suggested_severity": suggested_severity,
        "superseded_at": superseded_at,
        "created_at": created_at,
        "repositories": {"full_name": repo_name, "disconnected_at": disconnected_at},
        "scan_runs": {"merge_requests": {"title": live_title} if live_title is not None else None},
    }


def test_escape_ilike_escapes_wildcards_and_backslash_in_order():
    from policydesk_api.repositories.search import escape_ilike, escape_posix_regex

    assert escape_ilike(r"100%_a\b") == r"100\%\_a\\b"
    # Characters that could inject into PostgREST filter trees stay plain text.
    raw = 'a,b.eq.c(d)"e"\'f'
    assert escape_ilike(raw) == raw
    assert escape_posix_regex(r"a*b+c?d(e)[f]{g}|^$.\h") == r"a\*b\+c\?d\(e\)\[f\]\{g\}\|\^\$\.\\h"


@pytest.mark.parametrize(
    ("raw", "expected_number", "expected_text"),
    [
        ("", None, None),
        ("   ", None, None),
        ("a", None, None),
        ("#", None, None),
        ("%", None, None),
        ("5", 5, None),
        ("#5", 5, None),
        ("123", 123, "123"),
        ("#123", 123, "#123"),
        ("0", None, None),
        ("#0", None, None),
        ("99999999999", None, "99999999999"),
        ("๑๒๓", None, "๑๒๓"),
        ("  แก้ไขระบบ  ", None, "แก้ไขระบบ"),
        ("🔒 fix", None, "🔒 fix"),
        ("bad\ufffdchar", None, "bad\ufffdchar"),
    ],
)
def test_parse_query(raw, expected_number, expected_text):
    from policydesk_api.services.search import parse_query

    parsed = parse_query(raw)
    assert parsed.pr_number == expected_number
    assert parsed.text == expected_text


def test_parse_query_rejects_nul_and_lone_surrogates():
    from policydesk_api.services.search import parse_query

    with pytest.raises(HTTPException) as nul_exc:
        parse_query("hello\x00world")
    assert nul_exc.value.status_code == 422

    with pytest.raises(HTTPException) as surr_exc:
        parse_query("hello\ud800world")
    assert surr_exc.value.status_code == 422


def _user(email: str) -> AuthenticatedUser:
    return AuthenticatedUser(
        id=str(uuid4()), email=email, name="User", access_token="t", supabase=MagicMock()
    )


def test_pull_requests_ordered_best_match_then_newest_and_capped():
    from policydesk_api.services.search import MAX_RESULTS_PER_GROUP, search

    workspace = str(uuid4())
    user = _user("owner@example.com")

    exact_num = _pr_row(number=12, title="Unrelated", updated_at="2026-01-01T00:00:00+00:00")
    exact_title = _pr_row(number=20, title="12", updated_at="2026-01-02T00:00:00+00:00")
    prefix = _pr_row(number=21, title="12 step fix", updated_at="2026-01-03T00:00:00+00:00")
    contains_old = _pr_row(number=22, title="PR 12 old", updated_at="2026-01-04T00:00:00+00:00")
    contains_new = _pr_row(number=23, title="PR 12 new", updated_at="2026-12-27T00:00:00+00:00")
    extra_1 = _pr_row(number=24, title="PR 12 extra 1", updated_at="2026-12-26T00:00:00+00:00")
    extra_2 = _pr_row(number=25, title="PR 12 extra 2", updated_at="2026-12-25T00:00:00+00:00")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": OWNER, "status": "active"},
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_number",
            lambda *args, **kwargs: [exact_num],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_title",
            lambda *args, **kwargs: [
                exact_num,  # duplicate must be collapsed
                contains_old,
                prefix,
                exact_title,
                contains_new,
                extra_1,
                extra_2,
            ],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_reviews_by_number",
            lambda *args, **kwargs: [],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_reviews_by_stored_title",
            lambda *args, **kwargs: [],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_reviews_by_live_pr_title",
            lambda *args, **kwargs: [],
        )
        result = search(user, workspace, "12")

    assert len(result["pull_requests"]) == MAX_RESULTS_PER_GROUP == 5
    assert [row["id"] for row in result["pull_requests"]] == [
        exact_num["id"],
        exact_title["id"],
        prefix["id"],
        contains_new["id"],
        extra_1["id"],
    ]


def test_reviewer_never_queries_reviews_and_gets_empty_list():
    from policydesk_api.services.search import search

    workspace = str(uuid4())
    user = _user("rev@example.com")
    review_spy = MagicMock(side_effect=AssertionError("review query must not run for reviewers"))

    pr = _pr_row(number=1, title="Auth fix")
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": REVIEWER, "status": "active"},
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_number",
            lambda *args, **kwargs: [],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_title",
            lambda *args, **kwargs: [pr],
        )
        mp.setattr("policydesk_api.repositories.search.search_reviews_by_number", review_spy)
        mp.setattr("policydesk_api.repositories.search.search_reviews_by_stored_title", review_spy)
        mp.setattr("policydesk_api.repositories.search.search_reviews_by_live_pr_title", review_spy)
        result = search(user, workspace, "auth")

    assert set(result.keys()) == {"pull_requests", "reviews"}
    assert len(result["pull_requests"]) == 1
    assert result["reviews"] == []


@pytest.mark.parametrize("role", [OWNER, SECURITY_ADMIN])
def test_deciders_get_reviews_and_skip_stale_stored_titles(role):
    from policydesk_api.services.search import search

    workspace = str(uuid4())
    user = _user("sec@example.com")
    fresh = _review_row(
        pr_number=2, live_title="Auth check", created_at="2026-12-27T10:00:00+00:00"
    )
    stale = _review_row(
        pr_number=3,
        live_title="Renamed unrelated PR",
        stored_title="Old auth title",
        created_at="2026-12-26T10:00:00+00:00",
    )
    disconnected = _review_row(
        pr_number=4,
        live_title=None,
        stored_title="Auth after disconnect",
        created_at="2026-12-25T10:00:00+00:00",
        disconnected_at="2026-12-25T00:00:00+00:00",
        decision="risky",
        severity="high",
    )

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": role, "status": "active"},
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_number",
            lambda *args, **kwargs: [],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_title",
            lambda *args, **kwargs: [],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_reviews_by_number",
            lambda *args, **kwargs: [],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_reviews_by_stored_title",
            lambda *args, **kwargs: [stale, disconnected],
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_reviews_by_live_pr_title",
            lambda *args, **kwargs: [fresh],
        )
        result = search(user, workspace, "auth")

    assert [row["id"] for row in result["reviews"]] == [fresh["id"], disconnected["id"]]
    assert [row["status"] for row in result["reviews"]] == ["open", "completed"]
    assert result["reviews"][1]["repository_disconnected_at"] == "2026-12-25T00:00:00+00:00"


def test_search_rate_limit_returns_429_and_retry_after():
    from policydesk_api.services.search import search

    workspace = str(uuid4())
    user = _user("u@example.com")
    settings = get_settings()

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": REVIEWER, "status": "active"},
        )
        mp.setattr(
            "policydesk_api.repositories.search.search_pull_requests_by_title",
            lambda *args, **kwargs: [],
        )
        for _ in range(settings.search_limit):
            search(user, workspace, "test")
        with pytest.raises(HTTPException) as exc:
            search(user, workspace, "test")

    assert exc.value.status_code == 429
    assert exc.value.headers and int(exc.value.headers["Retry-After"]) >= 1


def test_repository_never_uses_postgrest_or_filter_strings():
    from policydesk_api.repositories import search as repo

    class SpyQuery:
        def __init__(self):
            self.calls: list[tuple[str, tuple]] = []

        def __getattr__(self, name):
            if name in {"or_", "and_"}:
                raise AssertionError(f"must not build PostgREST filter strings with {name}")

            def method(*args, **kwargs):
                self.calls.append((name, args))
                return self

            return method

        def execute(self):
            return SimpleNamespace(data=[])

    class SpyClient:
        def table(self, name):
            return SpyQuery()

    client = SpyClient()
    workspace = str(uuid4())
    repo.search_pull_requests_by_number(client, workspace, 42, limit=5)
    repo.search_pull_requests_by_title(client, workspace, "a,b.eq.c", limit=5)
    repo.search_reviews_by_number(client, workspace, 42, limit=5)
    repo.search_reviews_by_stored_title(client, workspace, "a,b.eq.c", limit=5)
    repo.search_reviews_by_live_pr_title(client, workspace, "a,b.eq.c", limit=5)


def test_route_rejects_overlong_query_and_non_members():
    workspace = str(uuid4())
    user = _user("u@example.com")
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        client = TestClient(app)
        assert (
            client.get(
                f"/api/v1/workspaces/{workspace}/search", params={"q": "x" * 101}
            ).status_code
            == 422
        )

        with pytest.MonkeyPatch.context() as mp:
            mp.setattr(
                "policydesk_api.services.search.require_reviewer_or_above",
                lambda *_: (_ for _ in ()).throw(
                    HTTPException(status_code=403, detail=NOT_A_MEMBER)
                ),
            )
            response = client.get(f"/api/v1/workspaces/{workspace}/search", params={"q": "hello"})
        assert response.status_code == 403
    finally:
        app.dependency_overrides.clear()
