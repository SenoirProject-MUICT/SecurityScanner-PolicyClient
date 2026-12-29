"""The sign-in and password-change limiter: window, reset and key separation, no auth service."""

import asyncio
import time

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.core.rate_limit import RateLimiter
from policydesk_api.main import app
from tests.unit.conftest import make_user

SIGN_IN = "/api/v1/auth/sign-in"
CHANGE = "/api/v1/auth/me/password"
LIMIT_MESSAGE = "Too many sign-in attempts. Try again in a few minutes."
# Settings defaults: 10 failures per email, 30 per address, 10 per account, all in 15 minutes.
PER_EMAIL, PER_ADDRESS, PER_USER, WINDOW = 10, 30, 10, 900
SESSION = {
    "access_token": "token",
    "refresh_token": "refresh",
    "expires_in": 3600,
    "user": {"id": "user-1", "email": "ada@example.com", "user_metadata": {"full_name": "Ada"}},
}


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(auth_routes.sessions, "require_live", lambda *args, **kwargs: "session")
    monkeypatch.setattr(auth_routes.passwords, "reset_pending", lambda *_: False)
    monkeypatch.setattr("policydesk_api.services.two_step.sign_in_gate", lambda _uid: None)
    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    yield TestClient(app)
    app.dependency_overrides.clear()


def fake_supabase(password: str = "right-password"):
    """_auth_request double: one password signs in, every other fails the way Supabase does
    for a wrong password or an email that has no account — the same answer for both."""

    async def auth_request(method, path, *, json=None, access_token=None):
        if "grant_type=password" in path and json and json.get("password") != password:
            raise HTTPException(status_code=400, detail="Invalid login credentials")
        return SESSION

    return auth_request


def fake_password_check(monkeypatch, calls: list | None = None, password: str = "right-password"):
    """The database's answer about an account's current password."""

    def matches(user_id, given):
        if calls is not None:
            calls.append(given)
            time.sleep(0.01)  # so a burst really overlaps
        return given == password

    monkeypatch.setattr(auth_routes.passwords, "current_password_matches", matches)


def attempt(client, email: str, password: str = "nope"):
    return client.post(SIGN_IN, json={"email": email, "password": password})


# --- the limiter itself ---


def test_blocks_only_once_the_limit_is_reached_inside_the_window():
    limiter = RateLimiter(WINDOW, 100, FakeClock())

    for _ in range(5):
        limiter.record("email:ada@example.com")

    assert limiter.retry_after("email:ada@example.com", 5) is not None
    assert limiter.retry_after("email:ada@example.com", 6) is None


def test_the_window_slides_and_the_key_is_free_again():
    clock = FakeClock()
    limiter = RateLimiter(WINDOW, 100, clock)

    for _ in range(3):
        limiter.record("key")
    assert limiter.retry_after("key", 3) is not None

    clock.advance(WINDOW + 1)
    assert limiter.retry_after("key", 3) is None


def test_the_wait_is_how_long_until_the_oldest_failure_expires():
    clock = FakeClock()
    limiter = RateLimiter(WINDOW, 100, clock)

    limiter.record("key")
    clock.advance(300)
    for _ in range(4):
        limiter.record("key")

    assert limiter.retry_after("key", 5) == WINDOW - 300


def test_clear_resets_one_key_and_leaves_its_neighbours_alone():
    limiter = RateLimiter(WINDOW, 100, FakeClock())

    for key in ("a", "b"):
        for _ in range(3):
            limiter.record(key)
    limiter.clear("a")

    assert limiter.retry_after("a", 3) is None
    assert limiter.retry_after("b", 3) is not None


def test_expired_keys_are_swept_so_the_cap_keeps_room_for_new_ones():
    clock = FakeClock()
    limiter = RateLimiter(WINDOW, 1, clock)

    limiter.record("expired")
    clock.advance(WINDOW + 1)
    limiter.record("fresh")
    limiter.record("fresh")

    assert limiter.retry_after("fresh", 2) is not None


def test_the_store_fails_open_when_the_cap_is_full_of_live_keys():
    clock = FakeClock()
    limiter = RateLimiter(WINDOW, 2, clock)

    for key in ("a", "b"):
        limiter.record(key)
        limiter.record(key)
    for _ in range(5):
        limiter.record("c")  # not tracked: the cap is full, so a flood cannot grow the store

    assert limiter.retry_after("c", 1) is None
    assert limiter.retry_after("a", 2) is not None


def test_the_number_of_tracked_keys_never_exceeds_the_cap():
    clock = FakeClock()
    limiter = RateLimiter(WINDOW, 3, clock)

    for index in range(50):
        limiter.record(f"key-{index}")

    assert len(limiter._attempts) == 3


# --- sign-in through the route ---


def test_ten_wrong_passwords_then_a_429_with_retry_after(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    for _ in range(PER_EMAIL):
        assert attempt(client, "ada@example.com").status_code == 400

    limited = attempt(client, "ada@example.com")
    assert limited.status_code == 429
    assert limited.json() == {"detail": LIMIT_MESSAGE}
    assert 1 <= int(limited.headers["Retry-After"]) <= WINDOW


def test_a_correct_sign_in_before_the_limit_still_works_and_clears_the_counter(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    for _ in range(PER_EMAIL - 1):
        assert attempt(client, "ada@example.com").status_code == 400

    signed_in = attempt(client, "ada@example.com", "right-password")
    assert signed_in.status_code == 200
    assert signed_in.json()["session"]["accessToken"] == "token"

    # The email counter started over: one more typo is still just a wrong password.
    assert attempt(client, "ada@example.com").status_code == 400


def test_email_case_cannot_multiply_attempts(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    for _ in range(PER_EMAIL):
        assert attempt(client, "Ada@Example.com").status_code == 400

    assert attempt(client, "ada@example.com").status_code == 429


@pytest.mark.parametrize("variant", ["Ada@Example.com", "  ada@example.com ", "ADA@EXAMPLE.COM"])
def test_a_mixed_case_or_padded_email_is_blocked_once_the_limit_is_reached(
    client, monkeypatch, variant
):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    for _ in range(PER_EMAIL):
        assert attempt(client, "ada@example.com").status_code == 400

    limited = attempt(client, variant)
    assert limited.status_code == 429
    assert limited.json() == {"detail": LIMIT_MESSAGE}


def test_unknown_emails_count_like_wrong_passwords(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    for _ in range(PER_EMAIL):
        # The fake answers exactly what Supabase answers for an email with no account.
        assert attempt(client, "nobody@example.com").status_code == 400

    assert attempt(client, "nobody@example.com", "right-password").status_code == 429


def test_another_email_is_not_affected(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    for _ in range(PER_EMAIL):
        attempt(client, "ada@example.com")
    assert attempt(client, "ada@example.com").status_code == 429

    assert attempt(client, "eve@example.com").status_code == 400


def test_one_address_cannot_walk_through_every_account(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())

    # One failure per email, so no email counter trips before the address counter does.
    for index in range(PER_ADDRESS):
        assert attempt(client, f"someone-{index}@example.com").status_code == 400

    assert attempt(client, "someone-next@example.com").status_code == 429


# --- the password-change endpoint ---


def test_ten_wrong_current_passwords_then_a_429(client, monkeypatch):
    fake_password_check(monkeypatch)

    async def never(*args, **kwargs):
        raise AssertionError("a wrong current password must not reach Auth")

    monkeypatch.setattr(auth_routes, "_auth_request", never)
    monkeypatch.setattr(auth_routes, "_admin_auth_request", never)

    for _ in range(PER_USER):
        response = client.post(
            CHANGE, json={"currentPassword": "nope", "newPassword": "new-password-1"}
        )
        assert response.status_code == 400
        assert response.json()["detail"] == "Current password is incorrect."

    limited = client.post(CHANGE, json={"currentPassword": "nope", "newPassword": "new-password-1"})
    assert limited.status_code == 429
    assert limited.json() == {"detail": LIMIT_MESSAGE}
    assert 1 <= int(limited.headers["Retry-After"]) <= WINDOW


def test_a_successful_password_change_clears_the_account_counter(client, monkeypatch):
    async def auth_request(method, path, *, json=None, access_token=None):
        return {}

    fake_password_check(monkeypatch)
    monkeypatch.setattr(auth_routes, "_auth_request", auth_request)

    for _ in range(PER_USER - 1):
        response = client.post(
            CHANGE, json={"currentPassword": "nope", "newPassword": "new-password-1"}
        )
        assert response.status_code == 400

    assert (
        client.post(
            CHANGE, json={"currentPassword": "right-password", "newPassword": "new-password-1"}
        ).status_code
        == 204
    )
    # The account counter started over rather than staying one short of the limit.
    assert (
        client.post(
            CHANGE, json={"currentPassword": "nope", "newPassword": "new-password-1"}
        ).status_code
        == 400
    )


# --- concurrent bursts: the attempt is reserved before the upstream await ---


def slow_upstream(calls: list, status: int = 400):
    """An upstream that yields to the event loop, so a burst really overlaps."""

    async def auth_request(method, path, *, json=None, access_token=None):
        calls.append(json)
        await asyncio.sleep(0.01)
        raise HTTPException(status_code=status, detail="Invalid login credentials")

    return auth_request


async def burst(path: str, body: dict, count: int) -> list[int]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        responses = await asyncio.gather(*(http.post(path, json=body) for _ in range(count)))
    return [response.status_code for response in responses]


def test_a_concurrent_sign_in_burst_reaches_upstream_at_most_the_limit(client, monkeypatch):
    calls: list = []
    monkeypatch.setattr(auth_routes, "_auth_request", slow_upstream(calls))

    statuses = asyncio.run(
        burst(SIGN_IN, {"email": "ada@example.com", "password": "nope"}, PER_EMAIL * 5)
    )

    assert len(calls) == PER_EMAIL
    assert statuses.count(400) == PER_EMAIL
    assert statuses.count(429) == PER_EMAIL * 4


def test_a_concurrent_password_change_burst_checks_at_most_the_limit(client, monkeypatch):
    calls: list = []
    fake_password_check(monkeypatch, calls)

    statuses = asyncio.run(
        burst(CHANGE, {"currentPassword": "nope", "newPassword": "new-password-1"}, PER_USER * 5)
    )

    assert len(calls) == PER_USER
    assert statuses.count(400) == PER_USER
    assert statuses.count(429) == PER_USER * 4


# --- only credential rejections count ---


@pytest.mark.parametrize("status", [500, 502, 503, 429])
def test_upstream_errors_and_supabase_429_do_not_count_as_failed_sign_ins(
    client, monkeypatch, status
):
    monkeypatch.setattr(auth_routes, "_auth_request", slow_upstream([], status))

    for _ in range(PER_EMAIL + 5):
        assert attempt(client, "ada@example.com").status_code == status

    # The user was never locked out: a correct password still gets through.
    monkeypatch.setattr(auth_routes, "_auth_request", fake_supabase())
    assert attempt(client, "ada@example.com", "right-password").status_code == 200


def test_a_401_counts_as_a_failed_sign_in(client, monkeypatch):
    monkeypatch.setattr(auth_routes, "_auth_request", slow_upstream([], 401))

    for _ in range(PER_EMAIL):
        assert attempt(client, "ada@example.com").status_code == 401

    assert attempt(client, "ada@example.com").status_code == 429


@pytest.mark.parametrize("status", [500, 503, 429])
def test_upstream_errors_do_not_count_as_failed_password_changes(client, monkeypatch, status):
    # A database that cannot check the password leaves it to an Auth sign-in, which can fail.
    monkeypatch.setattr(auth_routes.passwords, "current_password_matches", lambda *_: None)
    monkeypatch.setattr(auth_routes, "_auth_request", slow_upstream([], status))

    for _ in range(PER_USER + 5):
        response = client.post(
            CHANGE, json={"currentPassword": "nope", "newPassword": "new-password-1"}
        )
        assert response.status_code == status


def test_release_gives_back_one_reserved_attempt():
    limiter = RateLimiter(WINDOW, 100, FakeClock())
    limiter.record("key")
    stamp = limiter.record("key")

    limiter.release("key", stamp)

    assert limiter.retry_after("key", 2) is None
    assert limiter.retry_after("key", 1) is not None


@pytest.fixture(autouse=True)
def isolated_platform_limit_store(monkeypatch):
    from policydesk_api.services import administration

    monkeypatch.setattr(administration, "_cached_limits", None)
    monkeypatch.setattr(administration.repository, "rate_limits", lambda: {"value": {}})
