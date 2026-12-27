"""Unit tests for search parsing, permissions, rate limiting, and concurrency limits."""

import asyncio
import threading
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


def _user(email: str = "u@example.com") -> AuthenticatedUser:
    return AuthenticatedUser(
        id=str(uuid4()), email=email, name="User", access_token="t", supabase=MagicMock()
    )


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
        ("a*b", None, "a*b"),
        ("100%_a\\b", None, "100%_a\\b"),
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


@pytest.mark.parametrize(
    ("role", "expected_include_reviews"),
    [
        (OWNER, True),
        (SECURITY_ADMIN, True),
        (REVIEWER, False),
    ],
)
def test_search_delegates_once_with_role_scoped_review_flag(role, expected_include_reviews):
    from policydesk_api.services.search import MAX_RESULTS_PER_GROUP, search

    workspace = str(uuid4())
    user = _user()
    calls: list[dict] = []

    def fake_rpc(_client, workspace_id, *, include_reviews, pr_number, text, limit):
        calls.append(
            {
                "workspace_id": workspace_id,
                "include_reviews": include_reviews,
                "pr_number": pr_number,
                "text": text,
                "limit": limit,
            }
        )
        return {"pull_requests": [], "reviews": []}

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": role, "status": "active"},
        )
        mp.setattr("policydesk_api.services.search.get_admin_client", lambda: object())
        mp.setattr("policydesk_api.repositories.search.search_workspace", fake_rpc)
        result = search(user, workspace, "#42")

    assert result == {"pull_requests": [], "reviews": []}
    assert calls == [
        {
            "workspace_id": workspace,
            "include_reviews": expected_include_reviews,
            "pr_number": 42,
            "text": "#42",
            "limit": MAX_RESULTS_PER_GROUP,
        }
    ]


def test_search_rate_limit_returns_429_and_retry_after():
    from policydesk_api.services.search import search

    workspace = str(uuid4())
    user = _user()
    settings = get_settings()

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": REVIEWER, "status": "active"},
        )
        mp.setattr("policydesk_api.services.search.get_admin_client", lambda: object())
        mp.setattr(
            "policydesk_api.repositories.search.search_workspace",
            lambda *args, **kwargs: {"pull_requests": [], "reviews": []},
        )
        for _ in range(settings.search_limit):
            search(user, workspace, "test")
        with pytest.raises(HTTPException) as exc:
            search(user, workspace, "test")

    assert exc.value.status_code == 429
    assert exc.value.headers and int(exc.value.headers["Retry-After"]) >= 1


def test_in_flight_limiter_allows_two_per_person_and_always_releases():
    from policydesk_api.core.rate_limit import InFlightLimiter

    limiter = InFlightLimiter()
    with limiter.acquire("user-a", 2, "busy", retry_after=1):
        with limiter.acquire("user-a", 2, "busy", retry_after=1):
            # Third concurrent call for the same person is refused.
            with pytest.raises(HTTPException) as exc:
                with limiter.acquire("user-a", 2, "busy", retry_after=1):
                    pass
            assert exc.value.status_code == 429
            assert exc.value.headers == {"Retry-After": "1"}
            # Another person has independent slots.
            with limiter.acquire("user-b", 2, "busy", retry_after=1):
                pass

    # Error inside the block releases the slot.
    with pytest.raises(RuntimeError, match="boom"):
        with limiter.acquire("user-a", 2, "busy", retry_after=1):
            raise RuntimeError("boom")

    # Cancellation (BaseException) also releases the slot.
    with pytest.raises(asyncio.CancelledError):
        with limiter.acquire("user-a", 2, "busy", retry_after=1):
            raise asyncio.CancelledError()

    # Both slots are free again.
    with limiter.acquire("user-a", 2, "busy", retry_after=1):
        with limiter.acquire("user-a", 2, "busy", retry_after=1):
            pass


def test_search_concurrency_limit_is_two_per_person_across_workspaces():
    from policydesk_api.services.search import search

    user = _user()
    ws_a, ws_b, ws_c = str(uuid4()), str(uuid4()), str(uuid4())
    entered_count = 0
    count_lock = threading.Lock()
    both_entered = threading.Event()
    release = threading.Event()
    errors: list[BaseException] = []

    def slow_rpc(*args, **kwargs):
        nonlocal entered_count
        with count_lock:
            entered_count += 1
            if entered_count == 2:
                both_entered.set()
        release.wait(timeout=5)
        return {"pull_requests": [], "reviews": []}

    def worker(ws: str):
        try:
            search(user, ws, "token")
        except BaseException as exc:  # pragma: no cover - asserted below
            errors.append(exc)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": OWNER, "status": "active"},
        )
        mp.setattr("policydesk_api.services.search.get_admin_client", lambda: object())
        mp.setattr("policydesk_api.repositories.search.search_workspace", slow_rpc)

        t1 = threading.Thread(target=worker, args=(ws_a,))
        t2 = threading.Thread(target=worker, args=(ws_b,))
        t1.start()
        t2.start()
        try:
            assert both_entered.wait(timeout=5)
            with pytest.raises(HTTPException) as exc:
                search(user, ws_c, "token")
            assert exc.value.status_code == 429
            assert exc.value.headers and int(exc.value.headers["Retry-After"]) >= 1
        finally:
            release.set()
            t1.join(timeout=5)
            t2.join(timeout=5)

    assert errors == []


def test_search_releases_concurrency_slot_after_error():
    from policydesk_api.services.search import search

    user = _user()
    workspace = str(uuid4())

    def failing_rpc(*args, **kwargs):
        raise RuntimeError("db down")

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(
            "policydesk_api.services.search.require_reviewer_or_above",
            lambda *_: {"role": OWNER, "status": "active"},
        )
        mp.setattr("policydesk_api.services.search.get_admin_client", lambda: object())
        mp.setattr("policydesk_api.repositories.search.search_workspace", failing_rpc)
        for _ in range(3):
            with pytest.raises(RuntimeError, match="db down"):
                search(user, workspace, "token")

        mp.setattr(
            "policydesk_api.repositories.search.search_workspace",
            lambda *args, **kwargs: {"pull_requests": [], "reviews": []},
        )
        assert search(user, workspace, "token") == {"pull_requests": [], "reviews": []}


def test_repository_uses_single_search_workspace_rpc():
    from policydesk_api.repositories import search as repo

    seen: list[tuple[str, dict]] = []

    class SpyClient:
        def rpc(self, name, params):
            seen.append((name, params))
            return SimpleNamespace(
                execute=lambda: SimpleNamespace(data={"pull_requests": [], "reviews": []})
            )

    workspace = str(uuid4())
    result = repo.search_workspace(
        SpyClient(),
        workspace,
        include_reviews=True,
        pr_number=7,
        text="7",
        limit=5,
    )
    assert result == {"pull_requests": [], "reviews": []}
    assert seen == [
        (
            "search_workspace",
            {
                "p_workspace_id": workspace,
                "p_include_reviews": True,
                "p_pr_number": 7,
                "p_text": "7",
                "p_limit": 5,
            },
        )
    ]


def test_route_rejects_overlong_query_and_non_members():
    workspace = str(uuid4())
    user = _user()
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
