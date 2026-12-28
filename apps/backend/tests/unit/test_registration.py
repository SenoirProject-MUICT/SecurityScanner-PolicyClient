"""Creating an account with an invitation, a join code or a mailed link."""

import hashlib

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.v1.routes import auth
from policydesk_api.core.errors import CodedError
from policydesk_api.core.rate_limit import get_sign_in_limiter
from policydesk_api.main import app
from policydesk_api.repositories import email_services as email_repository
from policydesk_api.services import (
    account_proofs,
    admission,
    email_services,
    notifications,
    policy_reading,
    registration,
)
from policydesk_api.services import device_sessions as sessions

TOKEN = "t" * 43
PROOF = "a" * 64
CODE = "PD-1111-2222-3333-4444-5555-6666"
ACCOUNT = {"email": "Ada@Example.com", "name": " Ada ", "password": "long-enough-password"}
INVITE = ACCOUNT | {"admission": {"kind": "invite", "token": TOKEN}}
JOIN = ACCOUNT | {"admission": {"kind": "joinCode", "code": CODE}}
SESSION = {
    "access_token": "access",
    "refresh_token": "refresh",
    "expires_at": 1,
    "user": {"id": "u1", "email": "ada@example.com", "user_metadata": {"full_name": "Ada"}},
}
HASH = hashlib.sha256(b"PD111122223333444455556666").hexdigest()


class Backend:
    """Auth, the database and the mail settings, recording what the API asked of them."""

    def __init__(self, monkeypatch):
        self.calls, self.admin, self.signed_in, self.notified, self.reads = [], [], [], [], []
        self.queued = []
        self.link_state = "off"
        self.settings_error = None
        self.done_error = None
        self.reads_of_mail = []
        self.refusal = None  # what the database answers before an account is created
        self.admin_error = None
        self.sign_in_error = None
        self.created = True  # whether the insert committed
        self.joined = {"workspaceId": "w1", "inviteId": None}

        async def request(method, path, **kwargs):
            self.signed_in.append(kwargs.get("json"))
            if self.sign_in_error:
                raise self.sign_in_error
            return SESSION

        async def admin_request(method, path, **kwargs):
            self.admin.append(kwargs.get("json"))
            if self.admin_error:
                raise self.admin_error
            return {}

        async def no_avatar(*args):
            return None

        def call(name, params):
            self.calls.append((name, params))
            if name == "registration_email":
                self.queued.append(params["p_input"])
                return {}
            if name == "registration_link":
                return self.refusal
            if name == "join_workspace":
                return self.refusal or {"workspaceId": "w1"}
            if params["p_action"] == "done":
                if self.done_error:
                    raise self.done_error
                return {"done": self.created, **self.joined}
            return self.refusal or {}

        def saved_service():
            if self.settings_error:
                raise self.settings_error
            self.reads_of_mail.append("state")
            return {}

        def saved_settings():
            self.reads_of_mail.append("generation")
            return {"generation": 3}

        monkeypatch.setattr(email_repository, "overview", saved_settings)

        monkeypatch.setattr(email_repository, "active_service_secrets", saved_service)
        monkeypatch.setattr(email_services, "link_state", lambda active: self.link_state)
        monkeypatch.setattr(auth, "_auth_request", request)
        monkeypatch.setattr(auth, "_admin_auth_request", admin_request)
        monkeypatch.setattr(auth, "_avatar_url_with_token", no_avatar)
        monkeypatch.setattr(admission, "_call", call)
        monkeypatch.setattr(sessions, "require_live", lambda *args, **kwargs: None)
        monkeypatch.setattr(
            email_services,
            "overview",
            lambda: {"generation": 3},
        )
        monkeypatch.setattr(email_services, "encrypt_payload", lambda payload: "sealed")
        monkeypatch.setattr(account_proofs, "_origin", lambda: "https://zentra.test")
        monkeypatch.setattr(account_proofs, "_keyed", lambda label, value: PROOF)
        monkeypatch.setattr(
            notifications,
            "notify_workspace",
            lambda workspace, event, **kwargs: self.notified.append((workspace, event)),
        )
        monkeypatch.setattr(
            policy_reading, "request_reads_for_member", lambda *args: self.reads.append(args)
        )

    def actions(self):
        return [params.get("p_action", name) for name, params in self.calls]


@pytest.fixture
def backend(monkeypatch):
    get_sign_in_limiter.cache_clear()
    yield Backend(monkeypatch)
    get_sign_in_limiter.cache_clear()


client = TestClient(app)


def post(path: str, body: dict):
    return client.post(f"/api/v1{path}", json=body)


def refusal(response):
    return response.status_code, response.json()["code"]


def test_invitation_reserves_then_creates_that_account_and_signs_in(backend):
    backend.joined = {"workspaceId": "w1", "inviteId": "i1"}

    response = post("/auth/sign-up", INVITE)

    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["workspaceId"], body["emailVerified"]) == ("w1", False)
    assert body["session"]["accessToken"] == "access"
    reserved = backend.calls[0][1]["p_input"]
    assert reserved["purpose"] == "invite"
    assert reserved["email"] == "ada@example.com"
    assert reserved["name"] == "Ada"
    assert reserved["credential"] == hashlib.sha256(TOKEN.encode()).hexdigest()
    assert TOKEN not in str(backend.calls)
    [created] = backend.admin
    assert created["id"] == reserved["userId"]
    assert created["email"] == "ada@example.com"
    assert created["user_metadata"] == {"full_name": "Ada"}
    assert backend.notified == [("w1", "workspace.invitation_answered")]
    assert backend.reads == [("w1", reserved["userId"])]


def test_join_code_creates_a_reviewer_when_email_is_off(backend):
    response = post("/auth/sign-up", JOIN)

    assert response.status_code == 201, response.text
    assert response.json()["emailVerified"] is False
    reserved = backend.calls[0][1]["p_input"]
    assert (reserved["purpose"], reserved["credential"]) == ("join", HASH)
    assert CODE not in str(backend.calls)
    assert backend.notified == [("w1", "workspace.member_joined")]


@pytest.mark.parametrize("code", [CODE, "PD-0000"])
def test_join_code_needs_the_mailed_link_when_email_is_on_whatever_the_code(backend, code):
    backend.link_state = "available"

    response = post("/auth/sign-up", JOIN | {"admission": {"kind": "joinCode", "code": code}})

    assert refusal(response) == (403, "email_proof_required")
    assert backend.calls == [] and backend.admin == []


def test_mailed_link_verifies_the_address(backend):
    backend.link_state = "available"

    response = post("/auth/sign-up", JOIN | {"emailProofToken": PROOF})

    assert response.status_code == 201, response.text
    assert response.json()["emailVerified"] is True
    reserved = backend.calls[0][1]["p_input"]
    assert reserved["proof"] == hashlib.sha256(PROOF.encode()).hexdigest()


def test_mailed_link_with_open_registration_joins_no_workspace(backend):
    backend.joined = {"workspaceId": None, "inviteId": None}

    response = post("/auth/sign-up", ACCOUNT | {"emailProofToken": PROOF})

    assert response.status_code == 201, response.text
    assert response.json()["workspaceId"] is None
    assert backend.calls[0][1]["p_input"]["purpose"] == "open"
    assert backend.notified == []


@pytest.mark.parametrize(
    ("body", "error", "status"),
    [
        (INVITE, "admission_unavailable", 404),
        (INVITE, "invite_account_mismatch", 403),
        (JOIN, "admission_unavailable", 404),
        (JOIN, "account_unavailable", 409),
        (JOIN, "membership_disabled", 403),
        (JOIN, "registration_link_unavailable", 404),
        (JOIN, "registration_email_mismatch", 403),
        (JOIN, "registration_closed", 403),
    ],
)
def test_a_refusal_creates_nothing(backend, body, error, status):
    backend.refusal = {"error": error}

    response = post("/auth/sign-up", body)

    assert refusal(response) == (status, error)
    assert backend.admin == [] and backend.signed_in == []


def test_too_many_wrong_codes_says_when_to_try_again(backend):
    backend.refusal = {"error": "rate_limited", "retry_after": 3600}

    response = post("/auth/sign-up", JOIN)

    assert refusal(response) == (429, "rate_limited")
    assert response.headers["Retry-After"] == "3600"


def test_a_malformed_code_is_the_same_as_a_wrong_one(backend):
    response = post("/auth/sign-up", JOIN | {"admission": {"kind": "joinCode", "code": "nonsense"}})

    assert refusal(response) == (404, "admission_unavailable")
    assert backend.admin == []


@pytest.mark.parametrize(
    "body",
    [
        ACCOUNT | {"admission": {"kind": "invite"}},
        ACCOUNT | {"admission": {"kind": "joinCode", "token": TOKEN}},
        ACCOUNT | {"admission": {"kind": "invite", "token": TOKEN, "code": CODE}},
        ACCOUNT | {"admission": {"kind": "open", "code": CODE}},
        INVITE | {"emailProofToken": PROOF},
        INVITE | {"password": "short"},
    ],
)
def test_impossible_requests_are_refused_without_echoing_them(backend, body):
    response = post("/auth/sign-up", body)

    assert response.status_code == 422
    assert TOKEN not in response.text and CODE not in response.text
    assert body["password"] not in response.text
    assert backend.admin == []


@pytest.mark.parametrize(
    ("status", "error_code", "expected"),
    [
        (422, "email_exists", (409, "account_unavailable")),
        (422, "weak_password", (422, "password_rejected")),
        (500, None, (503, "temporarily_unavailable")),
    ],
)
def test_auth_refusing_the_account_is_said_plainly(backend, status, error_code, expected):
    backend.created = False
    backend.admin_error = auth.AuthRejection(status, "upstream words", error_code, None)

    response = post("/auth/sign-up", INVITE)

    assert refusal(response) == expected
    assert "upstream" not in response.text
    assert backend.signed_in == []


def test_a_lost_answer_after_the_account_was_made_still_signs_in(backend):
    backend.admin_error = sessions.unavailable()

    response = post("/auth/sign-up", INVITE)

    assert response.status_code == 201, response.text


def test_an_account_that_cannot_be_signed_in_says_to_sign_in(backend):
    backend.sign_in_error = sessions.unavailable()

    response = post("/auth/sign-up", INVITE)

    assert refusal(response) == (503, "auth_session_unavailable")


def test_asking_for_a_link_gives_one_answer_and_queues_after_it(backend):
    backend.link_state = "available"

    response = post(
        "/auth/registration-email",
        {"email": "Ada@Example.com", "admission": {"kind": "joinCode", "code": CODE}},
    )

    assert (response.status_code, response.json()) == (202, {"accepted": True})
    [queued] = backend.queued
    assert (queued["kind"], queued["email"], queued["credential"]) == (
        "join",
        "ada@example.com",
        HASH,
    )
    assert queued["digest"] == hashlib.sha256(PROOF.encode()).hexdigest()
    assert PROOF not in str(backend.queued) and CODE not in str(backend.queued)


def test_asking_for_a_link_needs_email(backend):
    response = post(
        "/auth/registration-email", {"email": "a@example.com", "admission": {"kind": "open"}}
    )

    assert refusal(response) == (409, "email_unavailable")
    assert backend.queued == []


def test_asking_for_links_is_limited_per_address_of_the_caller(backend):
    backend.link_state = "available"
    body = {"email": "a@example.com", "admission": {"kind": "open"}}

    statuses = [post("/auth/registration-email", body).status_code for _ in range(11)]

    assert statuses == [202] * 10 + [429]


def test_checking_a_mailed_link(backend):
    backend.refusal = {"admission": "joinCode", "expiresAt": "2027-01-01T00:00:00Z"}

    response = post("/auth/registration-email/inspect", {"token": PROOF})

    assert response.json() == backend.refusal
    assert response.headers["Cache-Control"] == "no-store"
    assert PROOF not in str(backend.calls)


def test_a_dead_mailed_link(backend):
    response = post("/auth/registration-email/inspect", {"token": PROOF})

    assert refusal(response) == (404, "registration_link_unavailable")


@pytest.mark.parametrize(
    ("answer", "status", "detail"),
    [
        ({"error": "admission_unavailable"}, 404, "This join code is invalid or has expired."),
        (
            {"error": "membership_disabled"},
            403,
            "Your access to this workspace is disabled. Contact the owner.",
        ),
        (
            {"error": "already_member", "workspaceId": "w9"},
            409,
            "You already belong to this workspace.",
        ),
        ({"error": "rate_limited", "retry_after": 60}, 429, "Too many tries. Try again later."),
    ],
)
def test_a_signed_in_join_keeps_its_answers(backend, answer, status, detail):
    from policydesk_api.services import workspace_members

    backend.refusal = answer
    user = type("User", (), {"id": "u1", "email": "a@example.com", "name": "A"})()

    with pytest.raises(Exception) as refused:
        workspace_members._join_workspace(user, CODE, "1.2.3.4")

    assert (refused.value.status_code, refused.value.detail) == (status, detail)
    assert backend.notified == []


def test_a_signed_in_join_sends_only_hashes(backend):
    from policydesk_api.services import workspace_members

    user = type("User", (), {"id": "u1", "email": "a@example.com", "name": "A"})()

    result = workspace_members._join_workspace(user, CODE, "1.2.3.4")

    assert result == {"success": True, "workspaceId": "w1"}
    [(name, params)] = backend.calls
    assert (name, params["p_hash"]) == ("join_workspace", HASH)
    assert "1.2.3.4" not in str(params)
    assert backend.notified == [("w1", "workspace.member_joined")]


def test_registration_names_are_wired():
    assert registration.PURPOSE == "registration"


def test_naming_open_admission_without_a_link_is_still_the_ordinary_sign_up(backend, monkeypatch):
    """The privileged create confirms the address in Auth: only a credential may reach it."""
    monkeypatch.setattr(admission, "registration_open", lambda: True)

    response = post("/auth/sign-up", ACCOUNT | {"admission": {"kind": "open"}})

    assert response.status_code == 200, response.text
    assert backend.admin == [] and backend.calls == []


def test_the_link_state_is_read_live_not_from_the_public_cache(backend, monkeypatch):
    """The sign-in pages may be told an older state; account creation may not act on one."""
    monkeypatch.setattr(email_services, "public_link_state", lambda: "off")
    backend.link_state = "available"

    assert refusal(post("/auth/sign-up", JOIN)) == (403, "email_proof_required")


@pytest.mark.parametrize("path", ["/auth/sign-up", "/auth/registration-email"])
def test_unreadable_email_settings_refuse_rather_than_read_as_off(backend, path):
    backend.settings_error = httpx.ConnectError("secret host")
    body = JOIN if path == "/auth/sign-up" else {"email": "a@example.com", "admission": {}}

    response = post(path, body)

    assert refusal(response) == (503, "temporarily_unavailable")
    assert "secret" not in response.text
    assert backend.calls == [] and backend.admin == []


@pytest.mark.parametrize(
    ("path", "body", "allowed"),
    [
        ("/auth/sign-up", JOIN, 30),
        ("/auth/registration-email/inspect", {"token": PROOF}, 60),
    ],
)
def test_the_limit_per_caller_address_names_itself(backend, path, body, allowed):
    for _ in range(allowed):
        assert post(path, body).status_code != 429

    response = post(path, body)

    assert refusal(response) == (429, "rate_limited")
    assert int(response.headers["Retry-After"]) > 0


def test_a_join_without_a_link_is_tied_to_the_mail_settings_it_was_judged_under(backend):
    """The generation is read first: mail turned on in between then shows as a change."""
    assert post("/auth/sign-up", JOIN).status_code == 201

    assert backend.calls[0][1]["p_input"]["mailGeneration"] == 3
    assert backend.reads_of_mail == ["generation", "state"]


def test_mail_turned_on_before_the_insert_asks_for_the_link(backend, monkeypatch):
    backend.created = False
    backend.admin_error = auth.AuthRejection(500, "Database error", "unexpected_failure", None)
    asked = []
    original = admission._call

    def call(name, params):
        if params.get("p_action") == "check":
            asked.append(params)
            return {"error": "email_proof_required"}
        return original(name, params)

    monkeypatch.setattr(admission, "_call", call)

    response = post("/auth/sign-up", JOIN)

    assert refusal(response) == (403, "email_proof_required")
    assert asked


@pytest.mark.parametrize(
    "failure",
    [CodedError(503, "temporarily_unavailable", "x"), KeyError("done"), None],
    ids=["refused", "unexpected", "says-not-done"],
)
def test_once_auth_has_made_the_account_a_failed_lookup_says_sign_in(backend, failure):
    backend.done_error = failure
    backend.created = failure is not None

    response = post("/auth/sign-up", INVITE)

    assert refusal(response) == (503, "auth_session_unavailable")


def test_a_failing_welcome_does_not_stop_the_sign_in(backend, monkeypatch):
    def broken(*args):
        raise RuntimeError("secret")

    monkeypatch.setattr(registration, "welcome", broken)

    response = post("/auth/sign-up", INVITE)

    assert response.status_code == 201, response.text


def test_an_unexpected_sign_in_failure_says_sign_in(backend):
    backend.sign_in_error = ValueError("secret")

    response = post("/auth/sign-up", INVITE)

    assert refusal(response) == (503, "auth_session_unavailable")
    assert "secret" not in response.text
