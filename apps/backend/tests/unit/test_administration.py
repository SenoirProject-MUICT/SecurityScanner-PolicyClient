from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import administration, platform_setup
from tests.unit.conftest import make_user

TRANSFER = str(UUID(int=1))


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("GET", "owner", None),
        ("POST", "owner/transfers", {"email": "recipient@example.com", "password": "secret"}),
        ("DELETE", f"owner/transfers/{TRANSFER}", None),
        ("GET", "audit?area=owner", None),
        ("GET", "rate-limits", None),
        ("PUT", "rate-limits", {"values": {"windowMinutes": 20}, "version": 1}),
        ("DELETE", "rate-limits", None),
        ("GET", "update", None),
        ("POST", "update/check", None),
        ("POST", "update", {"version": "v1.9.0"}),
        ("GET", "github", None),
        ("POST", "github/app/manifest", {"target": "personal"}),
    ],
)
def test_administration_requires_platform_owner(monkeypatch, method, path, body):
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: False)
    client = TestClient(app)
    url = f"/api/v1/platform/{path}"
    assert client.request(method, url, json=body).status_code == 401
    for role in ("reviewer", "security-admin", "workspace-owner"):
        member = make_user(role)
        monkeypatch.setitem(
            app.dependency_overrides, get_current_user, lambda member=member: member
        )
        assert client.request(method, url, json=body).status_code == 403


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "github/app-health"),
        ("GET", "me/ownership-offer"),
        ("POST", f"me/ownership-offer/{TRANSFER}/accept"),
        ("POST", f"me/ownership-offer/{TRANSFER}/decline"),
    ],
)
def test_public_facing_administration_routes_require_sign_in(method, path):
    assert TestClient(app).request(method, f"/api/v1/{path}").status_code == 401


@pytest.fixture
def owner_client(monkeypatch):
    owner = make_user("platform-owner")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda actor: actor == owner.id)
    monkeypatch.setattr(administration, "_admin_writes", administration.RateLimiter(60, 100))
    monkeypatch.setattr(administration, "_transfer_attempts", administration.RateLimiter(900, 100))
    return TestClient(app), owner


@pytest.mark.parametrize(
    "key,value",
    [
        (key, value)
        for key, (low, high) in administration.BOUNDS.items()
        for value in (low - 1, high + 1, 3.5, None)
    ],
)
def test_invalid_rate_limit_returns_a_field_error(owner_client, key, value):
    client, _ = owner_client
    response = client.put(
        "/api/v1/platform/rate-limits", json={"values": {key: value}, "version": 1}
    )
    assert response.status_code == 422
    assert key in response.json()["detail"]["fields"]


def test_rate_limit_version_conflict(owner_client, monkeypatch):
    client, _ = owner_client
    monkeypatch.setattr(
        administration.repository, "rpc", lambda *_args, **_kw: {"result": "conflict"}
    )
    response = client.put(
        "/api/v1/platform/rate-limits", json={"values": {"windowMinutes": 10}, "version": 3}
    )
    assert response.status_code == 409


def test_transfer_proves_the_senders_identity_before_lookup(owner_client, monkeypatch):
    from policydesk_api.api.v1.routes import platform

    client, owner = owner_client
    observed = []

    async def verify(email, password, request):
        assert (email, password) == (owner.email, "correct password")
        return {"user": {"id": "different-account"}}

    def rpc(*args, **kwargs):
        observed.append(kwargs)
        return {
            "id": TRANSFER,
            "toEmail": "recipient@example.com",
            "expiresAt": "2026-12-25T00:00:00Z",
        }

    monkeypatch.setattr(platform, "verify_sign_in", verify)
    monkeypatch.setattr(administration.repository, "rpc", rpc)
    body = {"email": "recipient@example.com", "password": "correct password"}
    assert client.post("/api/v1/platform/owner/transfers", json=body).status_code == 400
    assert observed == []

    async def verify_owner(*_args):
        return {"user": {"id": owner.id}}

    monkeypatch.setattr(platform, "verify_sign_in", verify_owner)
    assert client.post("/api/v1/platform/owner/transfers", json=body).status_code == 201
    assert observed == [
        {
            "p_actor": owner.id,
            "p_action": "create",
            "p_transfer": None,
            "p_email": body["email"],
        }
    ]


@pytest.mark.parametrize("account", ["owner", "different-account"])
def test_the_session_minted_by_the_password_step_up_is_revoked(owner_client, monkeypatch, account):
    from policydesk_api.api.v1.routes import auth, platform

    client, owner = owner_client
    calls = []

    async def verify(*_args):
        return {"user": {"id": owner.id if account == "owner" else account}, "access_token": "tok"}

    async def auth_request(method, path, *, json=None, access_token=None):
        calls.append((method, path, access_token))
        return {}

    monkeypatch.setattr(platform, "verify_sign_in", verify)
    monkeypatch.setattr(auth, "_auth_request", auth_request)
    monkeypatch.setattr(
        administration.repository, "rpc", lambda *a, **k: {"id": TRANSFER, "toEmail": "a@b.c"}
    )
    body = {"email": "recipient@example.com", "password": "correct password"}

    client.post("/api/v1/platform/owner/transfers", json=body)

    assert calls == [("POST", "/logout?scope=local", "tok")]


def test_a_failed_revocation_does_not_fail_the_transfer(owner_client, monkeypatch):
    from fastapi import HTTPException

    from policydesk_api.api.v1.routes import auth, platform

    client, owner = owner_client

    async def verify(*_args):
        return {"user": {"id": owner.id}, "access_token": "tok"}

    async def auth_request(*_args, **_kwargs):
        raise HTTPException(status_code=502, detail="auth down")

    monkeypatch.setattr(platform, "verify_sign_in", verify)
    monkeypatch.setattr(auth, "_auth_request", auth_request)
    monkeypatch.setattr(
        administration.repository, "rpc", lambda *a, **k: {"id": TRANSFER, "toEmail": "a@b.c"}
    )
    body = {"email": "recipient@example.com", "password": "correct password"}

    assert client.post("/api/v1/platform/owner/transfers", json=body).status_code == 201


def test_transfer_validation_never_echoes_the_submitted_password(owner_client):
    client, _ = owner_client
    password = "private-password" * 100
    response = client.post(
        "/api/v1/platform/owner/transfers",
        json={"email": "recipient@example.com", "password": password},
    )
    assert response.status_code == 422
    assert "private-password" not in response.text


def test_rate_limits_report_the_effective_locked_setup_configuration(
    owner_client, settings_env, monkeypatch
):
    client, _ = owner_client
    settings_env(setup_code_failures_per_address="7", setup_code_failures_total="70")
    monkeypatch.setattr(
        administration.repository, "rate_limits", lambda: {"value": {}, "version": 1}
    )
    assert client.get("/api/v1/platform/rate-limits").json()["locked"] == {
        "setupCodeFailuresPerAddress": 7,
        "setupCodeFailuresTotal": 70,
    }
