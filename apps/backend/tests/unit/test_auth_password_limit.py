"""UTF-8 72-byte password limit messaging on authentication routes."""

import asyncio

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.main import app


def test_sign_up_rejects_multibyte_password_over_72_utf8_bytes():
    client = TestClient(app)
    thai_password = "ก" * 30  # 30 characters, 90 UTF-8 bytes

    response = client.post(
        "/api/v1/auth/sign-up",
        json={"name": "Suda", "email": "suda@example.com", "password": thai_password},
    )

    assert response.status_code == 422
    body = str(response.json())
    assert "72 bytes" in body
    assert "UTF-8" in body
    assert "72 characters" not in body


def test_sign_up_accepts_72_utf8_byte_multibyte_password():
    payload = auth_routes.SignUpInput(
        name="Suda",
        email="suda@example.com",
        password="ก" * 24,  # 24 characters, 72 UTF-8 bytes
    )
    assert len(payload.password.encode("utf-8")) == 72


def test_auth_request_rewrites_supabase_72_char_password_error(monkeypatch):
    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def request(self, method, path, json=None, headers=None):
            return httpx.Response(
                422,
                json={"msg": "Password cannot be longer than 72 characters"},
            )

    monkeypatch.setattr(
        auth_routes,
        "get_settings",
        lambda: type("S", (), {"supabase_url": "https://auth.test", "supabase_anon_key": "anon"})(),
    )
    monkeypatch.setattr(auth_routes.httpx, "AsyncClient", FakeClient)

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            auth_routes._auth_request(
                "POST", "/signup", json={"email": "suda@example.com", "password": "ก" * 30}
            )
        )

    assert exc_info.value.status_code == 422
    assert "72 bytes" in exc_info.value.detail
    assert "UTF-8" in exc_info.value.detail
    assert "72 characters" not in exc_info.value.detail
