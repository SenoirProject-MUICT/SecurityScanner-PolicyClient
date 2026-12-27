"""Repeated failed sign-ins are throttled, against real Supabase Auth."""

import uuid

API = "/api/v1"
PASSWORD = "integration-test-password"
LIMIT_MESSAGE = "Too many sign-in attempts. Try again in a few minutes."
WINDOW = 900


def wrong_password(api, email: str):
    return api.post(f"{API}/auth/sign-in", json={"email": email, "password": "wrong-password"})


def test_repeated_wrong_passwords_end_in_a_429_with_retry_after(api, person):
    ada = person("Ada")

    for _ in range(10):
        response = wrong_password(api, ada.email)
        assert response.status_code == 400, response.text

    limited = wrong_password(api, ada.email)
    assert limited.status_code == 429
    assert limited.json() == {"detail": LIMIT_MESSAGE}
    assert 1 <= int(limited.headers["Retry-After"]) <= WINDOW


def test_unknown_emails_answer_the_same_and_count_the_same(api, person):
    ada = person("Ada")
    unknown = f"nobody-{uuid.uuid4().hex[:12]}@example.com"

    wrong = wrong_password(api, ada.email)
    missing = wrong_password(api, unknown)
    # Same status, same body: the limiter must not make guessing easier, in either direction.
    assert wrong.status_code == missing.status_code == 400
    assert wrong.json() == missing.json()

    # The call above already counted for the unknown email; nine more reach the limit.
    for _ in range(9):
        assert wrong_password(api, unknown).status_code == 400
    assert wrong_password(api, unknown).status_code == 429


def test_a_correct_sign_in_before_the_limit_still_works_and_resets_the_counter(api, person):
    ada = person("Ada")

    for _ in range(9):
        assert wrong_password(api, ada.email).status_code == 400

    fresh = api.post(f"{API}/auth/sign-in", json={"email": ada.email, "password": PASSWORD})
    assert fresh.status_code == 200, fresh.text

    # The counter restarted, so one more typo is still just a wrong password.
    assert wrong_password(api, ada.email).status_code == 400


def test_another_email_is_unaffected(api, person):
    ada, eve = person("Ada"), person("Eve")

    for _ in range(10):
        wrong_password(api, ada.email)
    assert wrong_password(api, ada.email).status_code == 429

    fresh = api.post(f"{API}/auth/sign-in", json={"email": eve.email, "password": PASSWORD})
    assert fresh.status_code == 200, fresh.text


def test_wrong_current_passwords_on_the_change_endpoint_are_limited_per_account(api, person):
    ada, eve = person("Ada"), person("Eve")
    body = {"currentPassword": "not-the-right-one", "newPassword": "brand-new-password-1"}

    for _ in range(10):
        response = ada.post("/auth/me/password", json=body)
        assert response.status_code == 400
        assert response.json() == {
            "detail": "Current password is incorrect.",
            "code": "current_password_incorrect",
        }

    limited = ada.post("/auth/me/password", json=body)
    assert limited.status_code == 429
    assert limited.json() == {"detail": LIMIT_MESSAGE}
    assert 1 <= int(limited.headers["Retry-After"]) <= WINDOW

    # The limit is per endpoint and per account: the session itself still works, and Eve
    # can change her own password.
    assert ada.get("/auth/me").status_code == 200
    assert (
        eve.post(
            "/auth/me/password",
            json={"currentPassword": PASSWORD, "newPassword": "brand-new-password-1"},
        ).status_code
        == 204
    )
