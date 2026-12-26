"""Changing one's own profile name is limited per person, with no auth service."""

import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.main import app
from tests.unit.conftest import make_user

ME = "/api/v1/auth/me"
HEADERS = {"Authorization": "Bearer token"}


@pytest.fixture
def account(monkeypatch):
    """The signed-in account's ID, and every name that reached the auth service."""
    state = {"id": "user-1", "sent": []}

    async def upstream(method, path, **kwargs):
        state["sent"].append(kwargs["json"]["data"]["full_name"])
        return {"id": state["id"], "email": "a@example.com", "user_metadata": {}}

    async def no_avatar(*args):
        return None

    monkeypatch.setattr(auth_routes, "_auth_request", upstream)
    monkeypatch.setattr(auth_routes, "_avatar_url_with_token", no_avatar)
    app.dependency_overrides[get_current_user] = lambda: make_user(state["id"])
    yield state
    app.dependency_overrides.clear()


def test_renaming_in_a_loop_is_stopped_for_that_person_only(account):
    client = TestClient(app)

    def rename(name):
        return client.patch(ME, json={"name": name}, headers=HEADERS)

    for number in range(10):
        assert rename(f"Name {number}").status_code == 200

    limited = rename("One too many")

    assert limited.status_code == 429, limited.text
    assert limited.json() == {"detail": "Too many profile changes. Try again in a few minutes."}
    assert 0 < int(limited.headers["Retry-After"]) <= 600
    assert len(account["sent"]) == 10, "a limited request never reaches the auth service"

    account["id"] = "user-2"
    assert rename("Someone else").status_code == 200
