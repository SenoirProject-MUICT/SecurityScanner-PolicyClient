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
