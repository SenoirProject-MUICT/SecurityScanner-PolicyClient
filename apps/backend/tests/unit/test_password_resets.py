import hashlib
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.main import app
from policydesk_api.services import account_proofs as proofs
from policydesk_api.services import email_messages, email_sender

ASK = "/api/v1/auth/password-resets"
COMPLETE = ASK + "/complete"
TOKEN = "a" * 64
PASSWORD = "a-new-password"


@pytest.fixture
def https(monkeypatch):
    monkeypatch.setattr(proofs.get_settings(), "app_base_url", "https://app.example/")
    monkeypatch.setattr(proofs.get_settings(), "email_encryption_key", "test-only")


@pytest.fixture
def stack(monkeypatch, https):
    """The database's answers by function, and Auth over a fake transport."""
    state = SimpleNamespace(
        calls=[],
        answers={"claim_password_reset": {"user": "user-1", "claim": "claim-1"}},
        sent=[],
        auth=200,
        error_code="weak_password",
    )

    def rpc(name, **params):
        state.calls.append((name, params))
        return state.answers.get(name, {})

    def handle(request: httpx.Request) -> httpx.Response:
        state.sent.append(request)
        if state.auth == "offline":
            raise httpx.ReadTimeout("slow", request=request)
        return httpx.Response(state.auth, json={"error_code": state.error_code, "msg": "upstream"})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        auth_routes,
        "httpx",
        SimpleNamespace(
            AsyncClient=lambda **kw: real(transport=httpx.MockTransport(handle), **kw),
            RequestError=httpx.RequestError,
            Response=httpx.Response,
        ),
    )
    monkeypatch.setattr(
        auth_routes,
        "get_settings",
        lambda: SimpleNamespace(
            supabase_url="http://auth.test", supabase_service_role_key="service"
        ),
    )
    monkeypatch.setattr(proofs.repository, "rpc", rpc)
    return state


def complete(stack, **body):
    body = {"token": TOKEN, "newPassword": PASSWORD} | body
    return TestClient(app).post(COMPLETE, json=body)


def finished(stack) -> list[str]:
    return [p["p_outcome"] for name, p in stack.calls if name == "finish_password_reset"]


def test_the_reset_link_keeps_the_token_in_the_fragment_and_only_a_nonce_is_queued(https):
    payload, digest = proofs.new_reset("a@example.org")
    link = proofs.reset_link(payload)
    assert link.startswith("https://app.example/reset-password#token=")
    token = link.split("=")[1]
    assert token not in str(payload)
    assert hashlib.sha256(token.encode()).hexdigest() == digest
    # A confirmation nonce never makes a reset token.
    assert digest != proofs.digest_of(proofs.confirmation_link(payload).split("=")[1])


def test_the_reset_email_says_who_asked_how_long_and_what_happens(https):
    payload, _ = proofs.new_reset("a@example.org")
    message = email_messages.compose(
        purpose="password_reset",
        token="job",
        from_name="Zentra",
        from_email="mail@example.com",
        to_email=payload["to"],
        link=proofs.reset_link(payload),
    )
    assert message["Subject"] == "Reset your Zentra password"
    for part in message.iter_parts():
        text = part.get_content()
        for words in (
            "a@example.org",
            "1 hour",
            "signs you out on every device",
            "Sent by Zentra at https://app.example",
        ):
            assert words in text


def test_a_reset_nobody_may_receive_is_dropped_without_sending(monkeypatch, https):
    finished_jobs, sent = [], []
    service = {"provider": "brevo", "host": "h", "port": 1, "tls_mode": "starttls",
               "from_email": "mail@example.com", "from_name": "Zentra"}  # fmt: skip
    job = {"id": "job", "purpose": "password_reset", "attempts": 1, "lease_token": "lease",
           "payload_ciphertext": "x", "service": service}  # fmt: skip
    monkeypatch.setattr(email_sender.repository, "claim", lambda _: job)
    monkeypatch.setattr(email_sender.repository, "finish", lambda *a: finished_jobs.append(a))
    monkeypatch.setattr(email_sender.email_services, "decrypt_credentials", lambda _: ("a", "b"))
    monkeypatch.setattr(
        email_sender.email_services,
        "decrypt_payload",
        lambda _: proofs.new_reset("nobody@example.org")[0],
    )
    monkeypatch.setattr(proofs, "bind_reset", lambda *a: False)
    assert email_sender.send_next(transport=lambda *a: sent.append(a)) is True
    assert sent == [] and finished_jobs == []


def test_a_new_password_is_saved_by_auth_and_no_session_comes_back(stack):
    reply = complete(stack)
    assert reply.status_code == 204 and reply.content == b""
    assert reply.headers["Cache-Control"] == "no-store"
    [request] = stack.sent
    assert (request.method, request.url.path) == ("PUT", "/auth/v1/admin/users/user-1")
    assert finished(stack) == ["done"]
    claimed = stack.calls[0][1]
    assert claimed["p_digest"] == hashlib.sha256(TOKEN.encode()).hexdigest()
    assert TOKEN not in str(stack.calls) and PASSWORD not in str(stack.calls)


@pytest.mark.parametrize(
    "answer, status, code",
    [
        ({"result": "invalid"}, 404, "reset_unavailable"),
        ({"result": "busy"}, 409, "recovery_in_progress"),
        ({"retry_after": 90}, 429, "rate_limited"),
    ],
)
def test_a_link_that_cannot_be_claimed_never_reaches_auth(stack, answer, status, code):
    stack.answers["claim_password_reset"] = answer
    reply = complete(stack)
    assert (reply.status_code, reply.json()["code"]) == (status, code)
    assert stack.sent == [] and finished(stack) == []


@pytest.mark.parametrize("status, error_code", [(422, "weak_password"), (400, "weak_password")])
def test_a_password_auth_refuses_ends_the_link(stack, status, error_code):
    stack.auth, stack.error_code = status, error_code
    reply = complete(stack)
    assert (reply.status_code, reply.json()["code"]) == (422, "password_rejected")
    assert "upstream" not in reply.text
    assert finished(stack) == ["rejected"]


@pytest.mark.parametrize("status", [400, 401, 403, 429])
def test_any_other_refusal_is_not_blamed_on_the_password(stack, status):
    stack.auth, stack.error_code = status, "something_else"
    reply = complete(stack)
    assert (reply.status_code, reply.json()["code"]) == (503, "temporarily_unavailable")
    assert "upstream" not in reply.text and "new link" in reply.json()["detail"]
    assert finished(stack) == ["rejected"]


@pytest.mark.parametrize("outage", ["offline", 500])
def test_no_answer_from_auth_is_reported_as_unknown(stack, outage):
    stack.auth = outage
    reply = complete(stack)
    assert (reply.status_code, reply.json()["code"]) == (503, "reset_outcome_unknown")
    assert finished(stack) == ["unknown"] and len(stack.sent) == 1


def test_no_answer_after_the_password_was_saved_counts_as_done(stack):
    stack.auth = "offline"
    stack.answers["finish_password_reset"] = {"result": "done"}
    assert complete(stack).status_code == 204


@pytest.mark.parametrize(
    "body",
    [
        {"newPassword": "short-1"},
        {"newPassword": "é" * 37},
        {"token": "not-a-token-secret"},
        {"extra": "field-secret"},
    ],
)
def test_the_password_rules_come_first_and_nothing_sent_is_repeated(stack, body):
    reply = complete(stack, **body)
    assert (reply.status_code, reply.json()["code"]) == (422, "validation_error")
    assert reply.headers["Cache-Control"] == "no-store"
    for value in body.values():
        assert value not in reply.text
    assert stack.calls == [] and stack.sent == []


def test_asking_queues_the_address_without_looking_up_an_account(stack, monkeypatch):
    monkeypatch.setattr(
        proofs.email_services,
        "overview",
        lambda: {"emailLinkState": "available", "generation": 3},
    )
    stack.answers["request_password_reset"] = {"accepted": True}
    reply = TestClient(app).post(ASK, json={"email": "Some@Example.org"})
    assert (reply.status_code, reply.json()) == (202, {"accepted": True})
    assert reply.headers["Cache-Control"] == "no-store"
    assert [name for name, _ in stack.calls] == ["request_password_reset"]
    params = stack.calls[0][1]
    assert params["p_generation"] == 3 and "example.org" not in str(params).lower()


def test_asking_with_email_off_answers_the_same(stack, monkeypatch):
    monkeypatch.setattr(
        proofs.email_services, "overview", lambda: {"emailLinkState": "off", "generation": 3}
    )
    stack.answers["request_password_reset"] = {"accepted": True}
    reply = TestClient(app).post(ASK, json={"email": "a@example.org"})
    assert (reply.status_code, reply.json()) == (202, {"accepted": True})
    assert stack.calls[0][1]["p_payload"] is None


def test_too_many_asks_say_when_to_try_again(stack, monkeypatch):
    monkeypatch.setattr(
        proofs.email_services, "overview", lambda: {"emailLinkState": "off", "generation": 3}
    )
    stack.answers["request_password_reset"] = {"retry_after": 3600}
    reply = TestClient(app).post(ASK, json={"email": "a@example.org"})
    assert (reply.status_code, reply.json()["code"]) == (429, "rate_limited")
    assert reply.headers["Retry-After"] == "3600"
