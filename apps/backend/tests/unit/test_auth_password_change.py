"""The change-own-password route: input validation and upstream wiring, with no auth service."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.main import app
from tests.unit.conftest import make_user

CHANGE = "/api/v1/auth/me/password"


@pytest.fixture
def client():
    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_current_password_must_not_be_empty(client):
    response = client.post(
        CHANGE, json={"currentPassword": "", "newPassword": "valid-new-password"}
    )

    assert response.status_code == 422
    assert "currentPassword" in str(response.json())


def test_new_password_must_be_at_least_8_characters(client):
    response = client.post(
        CHANGE, json={"currentPassword": "current-password", "newPassword": "short7"}
    )

    assert response.status_code == 422
    assert "newPassword" in str(response.json())


def test_new_password_over_72_utf8_bytes_is_rejected(client):
    response = client.post(
        CHANGE, json={"currentPassword": "current-password", "newPassword": "ก" * 30}
    )

    assert response.status_code == 422
    body = str(response.json())
    assert "72 bytes" in body
    assert "UTF-8" in body
    assert "72 characters" not in body


def test_new_password_same_as_the_current_one_is_refused(client):
    response = client.post(
        CHANGE, json={"currentPassword": "same-password", "newPassword": "same-password"}
    )

    assert response.status_code == 400
    assert response.json() == {"detail": "New password must be different."}


def test_a_wrong_current_password_gets_one_generic_message_and_no_update(client, monkeypatch):
    async def sign_in(*args, **kwargs):
        raise HTTPException(status_code=400, detail="Invalid login credentials")

    async def never(*args, **kwargs):
        raise AssertionError("the password must not be updated while the current one is wrong")

    monkeypatch.setattr(auth_routes, "_auth_request", sign_in)
    monkeypatch.setattr(auth_routes, "_admin_auth_request", never)

    response = client.post(
        CHANGE, json={"currentPassword": "not-the-password", "newPassword": "a-valid-new-password"}
    )

    assert response.status_code == 400
    assert response.json() == {"detail": "Current password is incorrect."}


def test_a_successful_change_verifies_then_updates_the_signed_in_account(client, monkeypatch):
    calls = {}

    async def sign_in(method, path, *, json=None, access_token=None):
        calls["verify"] = (method, path, json)
        return {}

    async def update(method, path, *, json=None):
        calls["update"] = (method, path, json)
        return {}

    monkeypatch.setattr(auth_routes, "_auth_request", sign_in)
    monkeypatch.setattr(auth_routes, "_admin_auth_request", update)

    response = client.post(
        CHANGE, json={"currentPassword": "current-password", "newPassword": "new-password-1"}
    )

    assert response.status_code == 204
    assert response.content == b""
    # The current password is proven the same way sign-in proves it, and the update addresses
    # the signed-in account's id only: the request body never picks the target.
    assert calls["verify"] == (
        "POST",
        "/token?grant_type=password",
        {"email": "user-1@example.com", "password": "current-password"},
    )
    assert calls["update"] == ("PUT", "/admin/users/user-1", {"password": "new-password-1"})


def test_refused_update_discards_the_password_check_session(client, monkeypatch):
    calls = []

    async def check(method, path, *, json=None, access_token=None):
        if access_token:
            calls.append((path, access_token))
        return {"access_token": "temporary"}

    async def refuse(*args, **kwargs):
        raise HTTPException(422, "Password refused")

    monkeypatch.setattr(auth_routes, "_auth_request", check)
    monkeypatch.setattr(auth_routes, "_admin_auth_request", refuse)
    response = client.post(
        CHANGE, json={"currentPassword": "old-password", "newPassword": "new-password"}
    )
    assert response.status_code == 422
    assert calls == [("/logout?scope=local", "temporary")]
