"""What the sign-in reply says for each Supabase Auth refusal, and that the limiter still counts them."""

from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.core.config import get_settings
from policydesk_api.main import app

SIGN_IN = "/api/v1/auth/sign-in"
INVALID = {"detail": "Invalid login credentials", "code": "invalid_credentials"}
UNCONFIRMED = {
    "detail": "Confirm your email address first, then sign in.",
    "code": "email_not_confirmed",
}
GENERAL = {"detail": "We could not sign you in. Try again.", "code": "sign_in_failed"}


def upstream(status: int, body: dict):
    """_auth_request double that parses a real Supabase Auth answer with the production parser."""

    async def request(method, path, *, json=None, access_token=None):
        response = httpx.Response(
            status, json=body, request=httpx.Request(method, "https://a.test")
        )
        return auth_routes._auth_response_data(response)

    return request


@pytest.fixture
def client(monkeypatch):
    return TestClient(app)


@pytest.mark.parametrize(
    "status, body",
    [
        (
            400,
            {"code": 400, "error_code": "invalid_credentials", "msg": "Invalid login credentials"},
        ),
        (
            401,
            {"code": 401, "error_code": "invalid_credentials", "msg": "Invalid login credentials"},
        ),
        # Older answers carry no error_code, only the OAuth-style error and description.
        (400, {"error": "invalid_grant", "error_description": "Invalid login credentials"}),
        (400, {"msg": "Invalid login credentials"}),
    ],
)
def test_a_wrong_password_gets_the_invalid_credentials_answer(client, monkeypatch, status, body):
    monkeypatch.setattr(auth_routes, "_auth_request", upstream(status, body))

    response = client.post(SIGN_IN, json={"email": "ada@example.com", "password": "wrong"})

    assert response.status_code == status
    assert response.json() == INVALID


def test_an_unconfirmed_address_gets_its_own_answer(client, monkeypatch):
    body = {"code": 400, "error_code": "email_not_confirmed", "msg": "Email not confirmed"}
    monkeypatch.setattr(auth_routes, "_auth_request", upstream(400, body))

    response = client.post(SIGN_IN, json={"email": "ada@example.com", "password": "right"})

    assert response.status_code == 400
    assert response.json() == UNCONFIRMED


@pytest.mark.parametrize(
    "status, body",
    [
        (400, {"code": 400, "error_code": "weak_password", "msg": "secret upstream text"}),
        (400, {"msg": "some odd answer without a code"}),
        (401, {"error_code": "over_request_rate_limit", "msg": "secret upstream text"}),
    ],
)
def test_any_other_refusal_gets_the_general_answer_and_no_upstream_text(
    client, monkeypatch, status, body
):
    monkeypatch.setattr(auth_routes, "_auth_request", upstream(status, body))

    response = client.post(SIGN_IN, json={"email": "ada@example.com", "password": "x"})

    assert response.status_code == status
    assert response.json() == GENERAL
    assert "secret" not in response.text
    assert "odd answer" not in response.text


@pytest.mark.parametrize(
    "body",
    [
        {"code": 400, "error_code": "invalid_credentials", "msg": "Invalid login credentials"},
        {"code": 400, "error_code": "email_not_confirmed", "msg": "Email not confirmed"},
        {"code": 400, "error_code": "weak_password", "msg": "secret upstream text"},
    ],
)
def test_every_refusal_still_counts_against_the_sign_in_limit(client, monkeypatch, body):
    # Counting must not change with the reply: each refusal is one failure for the email and for
    # the address, so the next attempt after the limit is refused with 429 instead of being tried.
    monkeypatch.setattr(auth_routes, "_auth_request", upstream(400, body))
    monkeypatch.setattr(auth_routes, "_client_address", lambda request: f"addr:{uuid4()}")
    email = f"{uuid4()}@example.com"
    limit = get_settings().sign_in_failures_per_email

    for _ in range(limit):
        response = client.post(SIGN_IN, json={"email": email, "password": "x"})
        assert response.status_code == 400

    blocked = client.post(SIGN_IN, json={"email": email, "password": "x"})
    assert blocked.status_code == 429
