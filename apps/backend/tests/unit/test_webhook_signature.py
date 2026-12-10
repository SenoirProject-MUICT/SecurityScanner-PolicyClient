"""GitHub webhook signature verification, on its own and at the HTTP boundary."""

import hashlib
import hmac
import json

import pytest
from fastapi.testclient import TestClient

from policydesk_api.integrations.github import verify_webhook_signature
from policydesk_api.main import app
from policydesk_api.services import github_webhooks

SECRET = "webhook-secret"
BODY = b'{"action":"opened"}'
URL = "/api/v1/integrations/github/webhook"


def sign(body: bytes, secret: str = SECRET) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def test_a_correct_signature_is_accepted():
    assert verify_webhook_signature(SECRET, BODY, sign(BODY))


@pytest.mark.parametrize(
    ("secret", "signature"),
    [
        (SECRET, None),
        (SECRET, ""),
        (SECRET, sign(BODY, "other-secret")),
        (SECRET, sign(b'{"action":"closed"}')),
        (SECRET, sign(BODY).removeprefix("sha256=")),
        (SECRET, "sha1=" + hmac.new(SECRET.encode(), BODY, hashlib.sha1).hexdigest()),
        # With no secret configured, nothing is accepted, not even a signature made with "".
        ("", sign(BODY, "")),
    ],
    ids=["missing", "empty", "wrong-secret", "other-body", "no-prefix", "sha1", "unconfigured"],
)
def test_anything_else_is_refused(secret, signature):
    assert not verify_webhook_signature(secret, BODY, signature)


@pytest.fixture
def client(settings_env, monkeypatch):
    settings_env(github_webhook_secret=SECRET)
    recorded = []
    monkeypatch.setattr(
        github_webhooks,
        "record_delivery",
        lambda *args: (recorded.append(args), ("ignored", None))[1],
    )
    with TestClient(app) as test_client:
        test_client.recorded = recorded
        yield test_client


def headers(body: bytes, **extra) -> dict:
    return {
        "X-Hub-Signature-256": sign(body),
        "X-GitHub-Event": "ping",
        "X-GitHub-Delivery": "d-1",
        **extra,
    }


def test_a_signed_delivery_is_recorded(client):
    response = client.post(URL, content=BODY, headers=headers(BODY))

    assert (response.status_code, response.json()) == (202, {"status": "ignored"})
    assert client.recorded == [("d-1", "ping", json.loads(BODY))]


def test_a_forged_delivery_is_rejected_before_anything_is_stored(client):
    response = client.post(
        URL, content=BODY, headers=headers(BODY, **{"X-Hub-Signature-256": sign(BODY, "guess")})
    )

    assert (response.status_code, client.recorded) == (401, [])


@pytest.mark.parametrize("missing", ["X-GitHub-Event", "X-GitHub-Delivery"])
def test_the_event_and_delivery_headers_are_required(client, missing):
    request_headers = headers(BODY)
    del request_headers[missing]

    assert client.post(URL, content=BODY, headers=request_headers).status_code == 400


def test_a_signed_body_that_is_not_json_is_rejected(client):
    assert client.post(URL, content=b"nope", headers=headers(b"nope")).status_code == 400
