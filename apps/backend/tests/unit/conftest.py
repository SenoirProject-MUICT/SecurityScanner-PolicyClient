import socket

import pytest

from policydesk_api.api.dependencies import AuthenticatedUser
from tests.conftest import clear_caches

SECRET = "unit-client-secret"


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError(f"a unit test tried to open a network connection: {args[1:]}")

    monkeypatch.setattr(socket.socket, "connect", refuse)


@pytest.fixture(autouse=True)
def _default_mfa_access_gates(request, monkeypatch):
    """Unrelated unit tests have no database; two-step tests exercise the real helpers directly."""
    if "test_two_step_sign_in" in request.node.nodeid:
        return
    monkeypatch.setattr("policydesk_api.services.two_step.enforce_workspace_mfa", lambda *_a: None)
    monkeypatch.setattr("policydesk_api.services.two_step.enforce_platform_mfa", lambda *_a: None)


@pytest.fixture
def settings_env(monkeypatch):
    """Set POLICYDESK_* values for one test."""

    def apply(**values: str) -> None:
        for name, value in values.items():
            monkeypatch.setenv(f"POLICYDESK_{name.upper()}", value)
        clear_caches()

    return apply


def make_user(user_id: str = "user-1", name: str = "Ada") -> AuthenticatedUser:
    return AuthenticatedUser(
        id=user_id,
        email=f"{user_id}@example.com",
        name=name,
        access_token="token",
        supabase=object(),
    )
