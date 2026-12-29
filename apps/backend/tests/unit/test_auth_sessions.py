"""Exercise the real dependency and routes with Auth and the database boundary stubbed."""

from types import SimpleNamespace
from uuid import uuid4

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient
from supabase_auth.errors import AuthApiError

from policydesk_api.api import dependencies
from policydesk_api.api.v1.routes import auth
from policydesk_api.core import supabase
from policydesk_api.main import app
from policydesk_api.services import admission

AUTH = "/api/v1/auth"
DEVICES = AUTH + "/me/sessions"
USER, CURRENT, OTHER = (str(uuid4()) for _ in range(3))


def token(**claims):
    return jwt.encode({"sub": USER, "session_id": CURRENT, **claims}, "x" * 32, algorithm="HS256")


@pytest.fixture
def api(monkeypatch):
    state = SimpleNamespace(calls=[], auth=[], live=True, refusal=None, rows=[])

    def get_user(bearer):
        state.auth.append(bearer)
        if state.refusal:
            raise AuthApiError("Rejected", 403, state.refusal)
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
    monkeypatch.setattr(supabase, "get_admin_client", lambda **kwargs: SimpleNamespace(rpc=rpc))
    monkeypatch.setattr(auth.account_proofs, "verified", lambda _: False)
    monkeypatch.setattr(auth, "_own_avatar_url", lambda *_: None)
    monkeypatch.setattr(admission, "registration_open", lambda: True)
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
    api.refusal = "bad_jwt"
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
    monkeypatch.setattr("policydesk_api.services.two_step.sign_in_gate", lambda _uid: None)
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
        return {}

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
    api.refusal = "session_not_found"
    assert api.client.post(AUTH + "/sign-out").status_code == 204
    assert not api.calls


def test_expired_bearer_requires_refresh_for_sign_out(api):
    api.refusal = "bad_jwt"
    result = api.client.post(AUTH + "/sign-out")
    assert result.status_code == 401
    assert result.json()["code"] == "session_invalid"


@pytest.mark.parametrize("path", ["/sign-in", "/sign-up", "/refresh"])
def test_failed_check_discards_only_new_grants(api, monkeypatch, path):
    calls = []

    async def grant(method, url, *, json=None, access_token=None):
        if access_token:
            calls.append((url, access_token))
        return {"user": {"id": USER}, "access_token": token(), "refresh_token": "refresh"}

    monkeypatch.setattr(auth, "_auth_request", grant)
    monkeypatch.setattr("policydesk_api.services.two_step.sign_in_gate", lambda _uid: None)
    api.live = False
    body = {"email": "ada@example.com", "password": "valid-password", "name": "Ada"}
    if path == "/refresh":
        body = {"refreshToken": "refresh"}
    result = api.client.post(AUTH + path, json=body)
    assert result.status_code == 401
    assert calls == ([] if path == "/refresh" else [("/logout?scope=local", token())])


def test_sign_in_keeps_the_client_credential_message(api, monkeypatch):
    async def refuse(*args, **kwargs):
        response = httpx.Response(
            400,
            json={"error_code": "invalid_credentials", "msg": "upstream details"},
            request=httpx.Request("POST", "https://auth.test/token"),
        )
        return auth._auth_response_data(response)

    monkeypatch.setattr(auth, "_auth_request", refuse)
    response = api.client.post(
        AUTH + "/sign-in", json={"email": "ada@example.com", "password": "short"}
    )
    assert response.status_code == 400
    assert response.json() == {"detail": "Invalid login credentials", "code": "invalid_credentials"}


def test_only_the_live_check_has_a_short_timeout(settings_env, monkeypatch):
    import httpx
    import respx

    settings_env(
        supabase_url="https://db.test",
        supabase_anon_key="anon",
        supabase_service_role_key="service",
    )
    user = SimpleNamespace(id=USER, user_metadata={}, email="ada@example.com")
    client = SimpleNamespace(auth=SimpleNamespace(get_user=lambda _: SimpleNamespace(user=user)))
    monkeypatch.setattr(dependencies, "create_user_client", lambda _: client)
    normal = supabase.get_admin_client().postgrest.session.timeout.read
    with respx.mock() as router:
        router.get("https://db.test/rest/v1/platform_maintenance").respond(
            200, json={"enabled": False}
        )
        check = router.post("https://db.test/rest/v1/rpc/check_device_session").mock(
            side_effect=httpx.ReadTimeout("slow")
        )
        response = TestClient(app).get(AUTH + "/me", headers={"Authorization": "Bearer " + token()})
        assert response.status_code == 503
        assert response.json()["code"] == "temporarily_unavailable"
        assert check.call_count == 1
        assert 0 < check.calls.last.request.extensions["timeout"]["read"] <= 5
    assert supabase.get_admin_client().postgrest.session.timeout.read == normal > 5


def test_confirmation_never_echoes_input(api, monkeypatch, caplog):
    path = AUTH + "/me/email-confirmation/complete"
    token_value = "ab" * 32
    malformed = api.client.post(path, json={"token": [token_value]})
    assert malformed.status_code == 422
    assert token_value not in malformed.text
    proofs = auth.account_proofs
    monkeypatch.setattr(proofs.get_settings(), "app_base_url", "https://zentra.example")
    monkeypatch.setattr(proofs.get_settings(), "email_encryption_key", "test-only")
    monkeypatch.setattr(
        proofs.email_services, "overview", lambda: {"emailLinkState": "available", "generation": 1}
    )

    def reject(name, **params):
        assert name == "complete_email_confirmation"
        assert token_value not in str(params)
        return {"result": "invalid"}

    monkeypatch.setattr(proofs.repository, "rpc", reject)
    response = api.client.post(path, json={"token": token_value})
    assert response.status_code == 404
    assert response.json()["code"] == "confirmation_unavailable"
    assert token_value not in response.text + caplog.text

    caplog.set_level("INFO")
    monkeypatch.setattr(
        proofs.repository,
        "rpc",
        lambda *a, **kw: {"emailVerified": True, "verifiedAt": "2026-12-28T00:00:00Z"},
    )
    assert api.client.post(path, json={"token": token_value}).status_code == 200
    assert caplog.messages.count("Email confirmation succeeded") == 1
    assert token_value not in caplog.text and "ada@example.com" not in caplog.text


@pytest.mark.parametrize("value", [r"\ud800", "a" * 63, "a" * 65, "A" * 64, "g" * 64])
def test_confirmation_rejects_malformed_tokens(api, value):
    response = api.client.post(
        AUTH + "/me/email-confirmation/complete",
        content='{"token":"' + value + '"}',
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"
