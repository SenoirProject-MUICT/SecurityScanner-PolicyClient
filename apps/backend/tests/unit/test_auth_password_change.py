"""The change-own-password route: input validation and upstream wiring, with no auth service."""

from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.core import supabase
from policydesk_api.main import app
from tests.unit.conftest import make_user

CHANGE = "/api/v1/auth/me/password"
CURRENT = "current-password"
NEW = "new-password-1"
BODY = {"currentPassword": CURRENT, "newPassword": NEW}
ADMIN_PATH = ("PUT", "/auth/v1/admin/users/user-1")
GRANT = ("POST", "/auth/v1/token")
OWN = ("PUT", "/auth/v1/user")


@pytest.fixture
def client():
    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture
def auth(monkeypatch):
    """Auth over a fake transport, and the database's answer about the current password."""
    state = SimpleNamespace(
        calls=[], checks=[], matches=True, check_error=None, answers={}, offline=set(), pending=[]
    )

    def handle(request: httpx.Request) -> httpx.Response:
        route = (request.method, request.url.path)
        state.calls.append((*route, request))
        if route in state.offline:
            raise httpx.ConnectError("no route", request=request)
        if route in state.answers:
            status, code = state.answers[route]
            return httpx.Response(status, json={"error_code": code, "msg": "upstream words"})
        if route == GRANT:
            return httpx.Response(200, json={"access_token": "temporary"})
        return httpx.Response(200, json={})

    real = httpx.AsyncClient

    def fake_client(**kwargs):
        return real(transport=httpx.MockTransport(handle), **kwargs)

    def rpc(name, params):
        if name == "password_reset_pending":
            pending = state.pending.pop(0) if state.pending else False
            return SimpleNamespace(execute=lambda: SimpleNamespace(data=pending))
        state.checks.append((name, params))

        def execute():
            if state.check_error:
                raise state.check_error
            return SimpleNamespace(data=state.matches)

        return SimpleNamespace(execute=execute)

    settings = SimpleNamespace(
        supabase_url="http://auth.test",
        supabase_anon_key="anon",
        supabase_service_role_key="service",
        rate_limit_window_seconds=900,
        password_change_failures_per_user=3,
    )
    monkeypatch.setattr(auth_routes, "get_settings", lambda: settings)
    monkeypatch.setattr(
        auth_routes,
        "httpx",
        SimpleNamespace(
            AsyncClient=fake_client, RequestError=httpx.RequestError, Response=httpx.Response
        ),
    )
    monkeypatch.setattr(supabase, "get_admin_client", lambda **kwargs: SimpleNamespace(rpc=rpc))
    return state


def routes(state):
    return [(method, path) for method, path, _ in state.calls]


def sent(request: httpx.Request):
    import json

    return json.loads(request.content)


def test_current_password_must_not_be_empty(client):
    response = client.post(
        CHANGE, json={"currentPassword": "", "newPassword": "valid-new-password"}
    )

    assert response.status_code == 422
    assert "currentPassword" in str(response.json())


def test_new_password_must_be_at_least_8_characters(client):
    response = client.post(CHANGE, json={"currentPassword": CURRENT, "newPassword": "short7"})

    assert response.status_code == 422
    assert "newPassword" in str(response.json())


def test_new_password_over_72_utf8_bytes_is_rejected(client):
    response = client.post(CHANGE, json={"currentPassword": CURRENT, "newPassword": "ก" * 30})

    assert response.status_code == 422
    body = str(response.json())
    assert "72 bytes" in body
    assert "UTF-8" in body
    assert "72 characters" not in body


def test_new_password_same_as_the_current_one_is_refused(client, auth):
    response = client.post(
        CHANGE, json={"currentPassword": "same-password", "newPassword": "same-password"}
    )

    assert response.status_code == 400
    assert response.json() == {
        "detail": "New password must be different.",
        "code": "password_unchanged",
    }
    assert auth.checks == []
    assert auth.calls == []


def test_a_change_uses_the_persons_own_session_and_creates_no_other(client, auth):
    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 204
    assert response.content == b""
    assert auth.checks == [("check_account_password", {"p_user": "user-1", "p_password": CURRENT})]
    assert routes(auth) == [OWN]
    request = auth.calls[0][2]
    assert request.headers["authorization"] == "Bearer token"
    assert request.headers["apikey"] == "anon"
    assert sent(request) == {"password": NEW, "current_password": CURRENT}


def test_a_wrong_current_password_never_reaches_auth(client, auth):
    auth.matches = False

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Current password is incorrect.",
        "code": "current_password_incorrect",
    }
    assert auth.calls == []


def test_wrong_current_passwords_are_limited(client, auth):
    auth.matches = False
    for _ in range(3):
        assert client.post(CHANGE, json=BODY).status_code == 400

    assert client.post(CHANGE, json=BODY).status_code == 429
    assert len(auth.checks) == 3


@pytest.mark.parametrize(
    "answer, status, code",
    [
        ((400, "current_password_invalid"), 400, "current_password_incorrect"),
        ((400, "current_password_required"), 400, "current_password_incorrect"),
        ((422, "same_password"), 400, "password_unchanged"),
        ((422, "weak_password"), 422, "password_rejected"),
        ((400, "validation_failed"), 422, "password_rejected"),
        ((403, "session_not_found"), 401, "session_invalid"),
        ((401, "bad_jwt"), 401, "session_invalid"),
        ((503, "unexpected_failure"), 503, "temporarily_unavailable"),
    ],
)
def test_what_auth_refuses_is_answered_in_our_own_words(client, auth, answer, status, code):
    auth.answers[OWN] = answer

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == status
    assert response.json()["code"] == code
    assert "upstream words" not in response.text
    assert routes(auth) == [OWN]


def test_an_unreachable_auth_is_temporary_and_not_retried_another_way(client, auth):
    auth.offline.add(OWN)

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 503
    assert routes(auth) == [OWN]


def test_a_database_failure_is_temporary_and_changes_nothing(client, auth):
    auth.check_error = APIError({"code": "57014", "message": "canceled"})

    for _ in range(5):
        response = client.post(CHANGE, json=BODY)
        assert response.status_code == 503
        assert response.json()["code"] == "temporarily_unavailable"

    assert auth.calls == []


# --- when the database cannot answer: sign in to check, then the admin update ---


def cannot_check(state, reason):
    if reason == "no_function":
        state.check_error = APIError({"code": "PGRST202", "message": "not found"})
    elif reason == "unsupported_character":
        state.check_error = APIError({"code": "22P05", "message": "unsupported"})
    else:
        state.matches = None


@pytest.mark.parametrize("reason", ["no_function", "unsupported_character", "unknown_hash"])
def test_without_the_database_check_auth_proves_the_password_first(client, auth, reason):
    cannot_check(auth, reason)

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 204
    assert routes(auth) == [GRANT, ADMIN_PATH]
    assert sent(auth.calls[0][2]) == {"email": "user-1@example.com", "password": CURRENT}
    assert sent(auth.calls[1][2]) == {"password": NEW}


def test_without_the_database_check_a_wrong_password_changes_nothing(client, auth):
    cannot_check(auth, "no_function")
    auth.answers[GRANT] = (400, "invalid_credentials")

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 400
    assert response.json()["code"] == "current_password_incorrect"
    assert routes(auth) == [GRANT]


def test_a_refused_admin_update_discards_the_password_check_session(client, auth):
    cannot_check(auth, "no_function")
    auth.answers[ADMIN_PATH] = (422, "weak_password")

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 422
    assert response.json()["code"] == "password_rejected"
    assert routes(auth) == [GRANT, ADMIN_PATH, ("POST", "/auth/v1/logout")]
    assert auth.calls[-1][2].headers["authorization"] == "Bearer temporary"
    assert auth.calls[-1][2].url.params["scope"] == "local"


def test_a_project_that_asks_to_sign_in_again_keeps_working(client, auth):
    """Hosted "secure password change": Auth wants more than the current password."""
    auth.answers[OWN] = (400, "reauthentication_needed")

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 204
    assert routes(auth) == [OWN, ADMIN_PATH]


@pytest.mark.parametrize(
    "path, body",
    [
        (CHANGE, {"currentPassword": "a-private-value"}),
        (CHANGE, {"currentPassword": CURRENT, "newPassword": "private"}),
        (CHANGE, {"current_pass": "a-private-value", "newPassword": NEW}),
        ("/api/v1/auth/sign-up", {"email": "ada@example.com", "password": "a-private-value"}),
        ("/api/v1/auth/sign-in", {"password": "a-private-value"}),
    ],
)
def test_validation_errors_do_not_repeat_what_was_sent(client, path, body):
    response = client.post(path, json=body)

    assert response.status_code == 422
    assert "private" not in response.text
    assert '"input"' not in response.text


def test_validation_errors_still_name_the_field_and_the_problem(client):
    response = client.post(CHANGE, json={"currentPassword": CURRENT, "newPassword": "short7"})

    [error] = response.json()["detail"]
    assert set(error) == {"type", "loc", "msg"}
    assert error["loc"] == ["body", "newPassword"]
    assert "8 characters" in error["msg"]


@pytest.mark.parametrize("outage", [500, 502, 503, "offline"])
def test_an_admin_update_auth_cannot_answer_is_temporary(client, auth, outage):
    cannot_check(auth, "no_function")
    if outage == "offline":
        auth.offline.add(ADMIN_PATH)
    else:
        auth.answers[ADMIN_PATH] = (outage, "unexpected_failure")

    response = client.post(CHANGE, json=BODY)

    assert response.status_code == 503
    assert response.json()["code"] == "temporarily_unavailable"
    # The session made to check the password is still revoked.
    assert routes(auth) == [GRANT, ADMIN_PATH, ("POST", "/auth/v1/logout")]


@pytest.mark.parametrize("database_can_check", [True, False])
def test_a_reset_that_starts_meanwhile_stops_the_write(client, auth, database_can_check):
    if not database_can_check:
        auth.matches = None
    auth.pending = [False, True]

    reply = client.post(
        CHANGE, json={"currentPassword": "old-password", "newPassword": "new-password-1"}
    )

    assert (reply.status_code, reply.json()["code"]) == (409, "recovery_in_progress")
    assert not [route for route in routes(auth) if route[0] == "PUT"]
