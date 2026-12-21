from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import github_app_credentials, github_health
from tests.unit.conftest import make_user


@pytest.fixture(autouse=True)
def fresh_cache(monkeypatch):
    monkeypatch.setattr(github_health, "_cache", None)
    monkeypatch.setattr(github_health, "get_github_app", lambda: SimpleNamespace(configured=False))
    monkeypatch.setattr(github_app_credentials, "load_stored_app", lambda: None)


@pytest.mark.parametrize(
    "error",
    [
        APIError({"message": "boom", "code": "500", "hint": None, "details": None}),
        httpx.ConnectError("down"),
    ],
)
def test_a_failing_sync_query_reports_a_degraded_state_not_a_500(monkeypatch, error):
    def failing(*_args, **_kwargs):
        raise error

    monkeypatch.setattr(github_health.administration, "rpc", failing)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: make_user("any"))

    response = TestClient(app).get("/api/v1/github/app-health")

    assert response.status_code == 200, response.text
    assert response.json()["state"] == "degraded"
    assert github_health.details()["checkError"] == "Could not check GitHub App health."
