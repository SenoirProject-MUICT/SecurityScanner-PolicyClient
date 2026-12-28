"""GET /auth/capabilities: what the sign-in pages may offer, told to anyone."""

from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.repositories import email_services as repository
from policydesk_api.services import admission, email_services

URL = "/api/v1/auth/capabilities"


class Server:
    """The two settings the call reads, and the reads it made."""

    def __init__(self, monkeypatch, settings_env):
        self.settings_env = settings_env
        self.configure()
        self.open: object = True
        self.secrets: object = None
        self.email_reads = 0
        monkeypatch.setattr(admission, "get_admin_client", lambda: SimpleNamespace(rpc=self.rpc))
        monkeypatch.setattr(repository, "active_service_secrets", self.active_service_secrets)

    def configure(self, **changes):
        self.settings_env(
            **{
                "supabase_url": "http://supabase.invalid",
                "supabase_service_role_key": "unit-service-key",
                "app_base_url": "https://zentra.example.com",
            }
            | changes
        )

    def rpc(self, name, params):
        assert (name, params) == ("registration_open", {})

        def execute():
            if isinstance(self.open, Exception):
                raise self.open
            return SimpleNamespace(data=self.open)

        return SimpleNamespace(execute=execute)

    def active_service_secrets(self):
        self.email_reads += 1
        if isinstance(self.secrets, Exception):
            raise self.secrets
        return self.secrets

    def save_email(self):
        self.secrets = {
            "username_ciphertext": email_services._encrypt("login@example.com"),
            "credential_ciphertext": email_services._encrypt("mail-key"),
        }


@pytest.fixture
def server(monkeypatch, settings_env):
    return Server(monkeypatch, settings_env)


def capabilities() -> dict:
    response = TestClient(app).get(URL)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


def test_anyone_is_told_exactly_these_four_things(server):
    server.save_email()

    assert capabilities() == {
        "registration": "open",
        "registrationPolicyAvailable": True,
        "emailLinkState": "available",
        "passwordRecovery": "email",
    }


def test_closed_registration_needs_an_invite_or_a_code(server):
    server.open = False

    body = capabilities()

    assert (body["registration"], body["registrationPolicyAvailable"]) == ("inviteOrCode", True)


def test_registration_is_read_on_every_call(server):
    assert capabilities()["registration"] == "open"
    server.open = False

    assert capabilities()["registration"] == "inviteOrCode"


@pytest.mark.parametrize(
    "error", [httpx.ConnectError("secret host"), RuntimeError("secret"), ValueError("secret")]
)
def test_an_unreadable_registration_setting_reads_as_closed(server, error):
    server.open = error

    body = capabilities()

    assert (body["registration"], body["registrationPolicyAvailable"]) == ("inviteOrCode", False)
    assert "secret" not in str(body)


def test_email_is_off_without_a_service_in_use(server):
    body = capabilities()

    assert (body["emailLinkState"], body["passwordRecovery"]) == ("off", "contactPlatformOwner")


def test_an_http_address_cannot_email_links(server):
    server.configure(app_base_url="http://zentra.example.com")
    server.save_email()

    body = capabilities()

    assert body["emailLinkState"] == "https_required"
    assert body["passwordRecovery"] == "contactPlatformOwner"


def test_email_is_off_when_the_saved_key_cannot_be_decrypted(server):
    server.save_email()
    server.configure(supabase_service_role_key="another-key")

    body = capabilities()

    assert (body["emailLinkState"], body["passwordRecovery"]) == ("off", "contactPlatformOwner")


@pytest.mark.parametrize(
    "error", [httpx.ConnectError("secret host"), RuntimeError("secret"), KeyError("secret")]
)
def test_email_is_off_when_the_setting_cannot_be_read(server, error):
    server.secrets = error

    body = capabilities()

    assert (body["registration"], body["emailLinkState"]) == ("open", "off")
    assert "secret" not in str(body)


def test_the_email_state_is_remembered_for_a_short_while(server, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(email_services, "monotonic", lambda: clock[0])
    assert capabilities()["emailLinkState"] == "off"

    server.save_email()
    clock[0] += email_services.PUBLIC_STATE_SECONDS - 1
    assert capabilities()["emailLinkState"] == "off"
    assert server.email_reads == 1

    clock[0] += 1
    assert capabilities()["emailLinkState"] == "available"
    assert server.email_reads == 2


def test_a_failed_email_read_is_not_remembered(server):
    server.secrets = httpx.ConnectError("down")
    assert capabilities()["emailLinkState"] == "off"

    server.save_email()

    assert capabilities()["emailLinkState"] == "available"
