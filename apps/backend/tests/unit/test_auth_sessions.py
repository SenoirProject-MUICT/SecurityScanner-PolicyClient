"""Exercise the real dependency and routes with Auth and the database boundary stubbed."""

from types import SimpleNamespace
from uuid import uuid4

import jwt
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api import dependencies
from policydesk_api.api.v1.routes import auth
from policydesk_api.core import supabase
from policydesk_api.main import app

AUTH = "/api/v1/auth"
DEVICES = AUTH + "/me/sessions"
USER, CURRENT, OTHER = (str(uuid4()) for _ in range(3))


def token(**claims):
    return jwt.encode({"sub": USER, "session_id": CURRENT, **claims}, "x" * 32, algorithm="HS256")


@pytest.fixture
def api(monkeypatch):
    state = SimpleNamespace(calls=[], auth=[], live=True, verified=True, rows=[])

    def get_user(bearer):
        state.auth.append(bearer)
        if not state.verified:
            raise HTTPException(401)
        user = SimpleNamespace(id=USER, user_metadata={}, email="ada@example.com")
        return SimpleNamespace(user=user)

    def rpc(name, params):
        state.calls.append((name, params))
        data = {
            "check_device_session": state.live,
            "list_device_sessions": state.rows,
            "revoke_device_sessions": 2,
        }[name]
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=data))

    client = SimpleNamespace(auth=SimpleNamespace(get_user=get_user))
    monkeypatch.setattr(dependencies, "create_user_client", lambda _: client)
    monkeypatch.setattr(supabase, "get_admin_client", lambda: SimpleNamespace(rpc=rpc))
    monkeypatch.setattr(auth, "_own_avatar_url", lambda *_: None)
    state.client = TestClient(app, headers={"Authorization": f"Bearer {token()}"})
    return state


def test_one_lookup_for_signed_in_requests_and_fail_closed(api):
    assert api.client.get(AUTH + "/me").status_code == 200
    assert api.auth == [token()]
    assert api.calls == [
        (
            "check_device_session",
            {"p_user": USER, "p_current": CURRENT, "p_label": None, "p_touch": True},
        )
    ]
    api.live = False
    response = api.client.get(AUTH + "/me")
    assert response.status_code == 401
    assert response.json()["code"] == "session_invalid"


@pytest.mark.parametrize(
    "bearer",
    [
        token(session_id=None),
        token(session_id="bad"),
        token(session_id="0" * 32),
        token(sub=OTHER),
        "bad",
    ],
)
def test_invalid_claims_never_reach_service_role(api, bearer):
    result = api.client.get(AUTH + "/me", headers={"Authorization": f"Bearer {bearer}"})
    assert result.status_code == 401
    assert not api.calls


def test_rejected_bearer_cannot_choose_a_session(api):
    api.verified = False
    assert api.client.delete(DEVICES + "/others").status_code == 401
    assert not api.calls


def test_revocations_use_verified_ids(api):
    assert api.client.delete(DEVICES + "/others").json() == {"revokedCount": 2}
    assert api.calls[-1] == (
        "revoke_device_sessions",
        {"p_user": USER, "p_current": CURRENT, "p_target": None},
    )
    assert api.client.delete(DEVICES + "/" + OTHER).status_code == 204
    assert api.calls[-1][1]["p_target"] == OTHER
    response = api.client.delete(DEVICES + "/" + CURRENT.upper())
    assert response.status_code == 409
    assert response.json()["code"] == "current_session"
    assert api.calls[-1][0] == "check_device_session"


@pytest.mark.parametrize("suffix", ["?after=private", "?limit=101", "?limit=0", "/private"])
def test_bad_inputs_are_redacted(api, suffix):
    response = api.client.request("DELETE" if suffix.startswith("/") else "GET", DEVICES + suffix)
    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"
    assert "private" not in response.text


def test_sign_in_captures_only_a_label_and_refresh_checks_liveness(api, monkeypatch):
    async def issue(*args, **kwargs):
        return {"user": {"id": USER}, "access_token": token(), "refresh_token": "refresh"}

    monkeypatch.setattr(auth, "_auth_request", issue)
    response = api.client.post(
        AUTH + "/sign-in",
        json={"email": "ada@example.com", "password": "pw"},
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/121.0 private"},
    )
    assert response.status_code == 200
    assert api.calls[-1][1]["p_label"] == "Chrome on Windows"
    api.live = False
    response = api.client.post(AUTH + "/refresh", json={"refreshToken": "refresh"})
    assert response.status_code == 401
    assert api.calls[-1][1]["p_label"] is None
    assert api.calls[-1][1]["p_touch"] is False


def test_sign_out_is_local_and_idempotent(api, monkeypatch):
    calls = []

    async def logout(method, path, *, access_token):
        calls.append((method, path, access_token))
        raise HTTPException(403)

    monkeypatch.setattr(auth, "_auth_request", logout)
    url = AUTH + "/sign-out"
    assert api.client.post(url).status_code == 204
    assert calls == [("POST", "/logout?scope=local", token())]
    assert (
        api.client.post(
            url, headers={"Authorization": "Bearer " + token(session_id=None)}
        ).status_code
        == 401
    )
    assert TestClient(app).post(url).json()["code"] == "sign_in_required"
    assert len(calls) == 1


def test_sign_out_does_not_report_success_on_auth_outage(api, monkeypatch):
    def unavailable(token):
        raise TimeoutError("internal upstream details")

    monkeypatch.setattr(dependencies, "create_user_client", unavailable)
    response = api.client.post(AUTH + "/sign-out")
    assert response.status_code == 503
    assert response.json()["code"] == "temporarily_unavailable"
    assert "internal" not in response.text


def test_sign_out_allows_a_revoked_bearer(api):
    api.verified = False
    assert api.client.post(AUTH + "/sign-out").status_code == 204
    assert not api.calls
