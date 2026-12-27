"""Sign-up follows openRegistration, and the first owner is created through a setup reservation."""

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.v1.routes import auth
from policydesk_api.main import app
from policydesk_api.services import admission, platform_setup
from policydesk_api.services import device_sessions as sessions

ACCOUNT = {"email": "ada@example.com", "name": "Ada", "password": "long-enough-password"}
OWNER = ACCOUNT | {"code": "AAAA-BBBB-CCCC-DDDD"}
SESSION = {
    "access_token": "access",
    "refresh_token": "refresh",
    "expires_at": 1,
    "user": {"id": "u1", "email": "ada@example.com", "user_metadata": {"full_name": "Ada"}},
}


class Backend:
    """Auth and the database, recording what the API asked of them."""

    def __init__(self, monkeypatch):
        self.open, self.auth, self.admin, self.reserved = [True], [], [], []
        self.devices, self.device_error = [], None
        self.admin_error: HTTPException | None = None
        self.sign_in_error: HTTPException | None = None
        self.claimed = False
        self.session = SESSION

        async def request(method, path, **kwargs):
            self.auth.append((path, kwargs.get("json")))
            if self.sign_in_error:
                raise self.sign_in_error
            return self.session

        async def admin_request(method, path, **kwargs):
            self.admin.append((method, path, kwargs.get("json")))
            if self.admin_error:
                raise self.admin_error
            return {}

        async def no_avatar(*args):
            return None

        def require_live(token, user_id, label=None, *, touch=True):
            self.devices.append((label, touch))
            if self.device_error:
                raise self.device_error

        def check_code(code, address):
            if code != OWNER["code"]:
                raise HTTPException(400, "That setup code is wrong or has expired.")
            return "code-hash"

        monkeypatch.setattr(auth, "_auth_request", request)
        monkeypatch.setattr(auth, "_admin_auth_request", admin_request)
        monkeypatch.setattr(auth, "_avatar_url_with_token", no_avatar)
        monkeypatch.setattr(admission, "registration_open", lambda: self.open.pop(0))
        monkeypatch.setattr(admission, "reserve_setup", lambda *args: self.reserved.append(args))
        monkeypatch.setattr(platform_setup, "check_code", check_code)
        monkeypatch.setattr(platform_setup, "setup_completed", lambda: self.claimed)
        monkeypatch.setattr(sessions, "require_live", require_live)
        monkeypatch.setattr(sessions, "verified_session_id", lambda *args: "session-1")


@pytest.fixture
def backend(monkeypatch):
    return Backend(monkeypatch)


def post(path: str, body: dict):
    return TestClient(app).post(f"/api/v1{path}", json=body)


def test_open_registration_signs_up_as_before(backend):
    response = post("/auth/sign-up", ACCOUNT)

    assert response.status_code == 200, response.text
    assert backend.auth == [
        (
            "/signup",
            {
                "email": ACCOUNT["email"],
                "password": ACCOUNT["password"],
                "data": {"full_name": "Ada"},
            },
        )
    ]


def test_closed_registration_refuses_before_asking_auth(backend):
    backend.open = [False]

    response = post("/auth/sign-up", ACCOUNT)

    assert (response.status_code, response.json()["code"]) == (403, "registration_closed")
    assert backend.auth == []


def test_closing_during_a_sign_up_is_said_plainly(backend):
    backend.open = [True, False]
    backend.sign_in_error = HTTPException(500, "Database error saving new user")

    response = post("/auth/sign-up", ACCOUNT)

    assert (response.status_code, response.json()["code"]) == (403, "registration_closed")


def test_an_unreadable_setting_refuses_sign_up(monkeypatch, backend):
    monkeypatch.undo()
    monkeypatch.setattr(auth, "_auth_request", None)  # calling it would fail with a 500

    response = post("/auth/sign-up", ACCOUNT)

    assert (response.status_code, response.json()["code"]) == (503, "temporarily_unavailable")


def test_the_first_owner_is_the_account_the_reservation_names(backend):
    response = post("/setup/owner-account", OWNER)

    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["isPlatformOwner"], body["nextStep"]) == (True, "registration")
    assert body["session"]["accessToken"] == "access"
    [(user_id, email, _key, code_hash)] = backend.reserved
    assert (email, code_hash) == (ACCOUNT["email"], "code-hash")
    assert backend.admin == [
        (
            "POST",
            "/admin/users",
            {
                "id": user_id,
                "email": ACCOUNT["email"],
                "password": ACCOUNT["password"],
                "email_confirm": True,
                "user_metadata": {"full_name": "Ada"},
            },
        )
    ]


def test_a_wrong_setup_code_reserves_nothing(backend):
    response = post("/setup/owner-account", OWNER | {"code": "WRONG"})

    assert (response.status_code, response.json()["code"]) == (400, "setup_code_invalid")
    assert backend.reserved == backend.admin == []


@pytest.mark.parametrize("password", ["sh0rt!", "\u0e01" * 30])
def test_a_refused_owner_password_is_never_repeated_back(backend, password):
    response = post("/setup/owner-account", OWNER | {"password": password})

    assert (response.status_code, response.json()["code"]) == (422, "validation_error")
    assert response.json()["fields"][0]["path"] == "password"
    assert password not in response.text and OWNER["code"] not in response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert backend.reserved == []


@pytest.mark.parametrize(
    ("auth_error", "claimed", "status", "code"),
    [
        (
            HTTPException(422, "A user with this email address has already been registered"),
            False,
            409,
            "account_unavailable",
        ),
        (HTTPException(422, "Password is known to be weak"), False, 422, "password_rejected"),
        (HTTPException(500, "Database error creating new user"), True, 404, "setup_closed"),
        (
            HTTPException(500, "Database error creating new user"),
            False,
            503,
            "temporarily_unavailable",
        ),
    ],
)
def test_a_refused_owner_account_says_why(backend, auth_error, claimed, status, code):
    backend.admin_error, backend.claimed = auth_error, claimed

    response = post("/setup/owner-account", OWNER)

    assert (response.status_code, response.json()["code"]) == (status, code)
    assert backend.auth == []


def test_a_failed_first_sign_in_says_the_account_is_ready(backend):
    backend.sign_in_error = HTTPException(500, "no session")

    response = post("/setup/owner-account", OWNER)

    assert (response.status_code, response.json()["code"]) == (503, "auth_session_unavailable")
    assert "Sign in" in response.json()["detail"]


def test_the_first_owner_device_is_labelled_like_any_sign_in(backend):
    agent = "Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537.36"

    response = TestClient(app).post(
        "/api/v1/setup/owner-account", json=OWNER, headers={"user-agent": agent}
    )

    assert response.status_code == 201, response.text
    assert backend.devices == [(sessions.device_label(agent), True)]


def test_a_failed_device_check_leaves_no_session_behind(backend):
    backend.device_error = sessions.invalid_session()

    response = post("/setup/owner-account", OWNER)

    assert (response.status_code, response.json()["code"]) == (503, "auth_session_unavailable")
    assert backend.auth[-1][0] == "/logout?scope=local"


UNREADABLE = [
    APIError({"code": "PGRST000", "message": "down", "details": "row of ada@x.test"}),
    httpx.ConnectError("database is down"),
    RuntimeError("not configured"),
]


@pytest.mark.parametrize("error", UNREADABLE)
@pytest.mark.parametrize("step", ["check_code", "setup_completed"])
def test_an_unreadable_setup_record_is_a_503(backend, monkeypatch, caplog, step, error):
    def unreadable(*args):
        raise error

    monkeypatch.setattr(platform_setup, step, unreadable)
    if step == "setup_completed":  # read only to explain why Auth refused
        backend.admin_error = HTTPException(500, "Database error creating new user")

    response = post("/setup/owner-account", OWNER)

    assert (response.status_code, response.json()["code"]) == (503, "temporarily_unavailable")
    assert "ada@x.test" not in caplog.text


def test_a_first_sign_in_without_a_session_says_the_account_is_ready(backend):
    backend.session = {"user": SESSION["user"]}

    response = post("/setup/owner-account", OWNER)

    assert (response.status_code, response.json()["code"]) == (503, "auth_session_unavailable")
