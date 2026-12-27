"""GET /health/ready: can the API reach its database? It needs no sign-in, so it says nothing else."""

import logging

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.services import maintenance

READY = "/api/v1/health/ready"
TABLE = "http://supabase.test/rest/v1/platform_setup"


@pytest.fixture
def database(settings_env):
    settings_env(
        supabase_url="http://supabase.test", supabase_service_role_key="service-role-SECRET"
    )
    with respx.mock(assert_all_called=False) as mock:
        yield mock.get(url__startswith=TABLE)


def test_it_is_ready_when_the_database_answers(database):
    database.respond(200, json=[])

    response = TestClient(app).get(READY)

    assert (response.status_code, response.json()) == (200, {"status": "ok"})
    sent = database.calls.last.request
    assert sent.headers["apikey"] == "service-role-SECRET"
    assert sent.extensions["timeout"]["connect"] <= 5
    assert sent.url.params["limit"] == "1"


@pytest.mark.parametrize(
    "failure",
    [
        {"return_value": httpx.Response(404, json={"message": "relation does not exist"})},
        {"return_value": httpx.Response(500, text="password authentication failed for db:5432")},
        {"side_effect": httpx.ConnectError("could not reach db.internal:5432")},
        {"side_effect": httpx.ReadTimeout("timed out")},
    ],
)
def test_it_gives_no_detail_when_the_database_does_not_answer(database, failure, caplog):
    caplog.set_level(logging.DEBUG)
    database.mock(**failure)

    response = TestClient(app).get(READY)

    assert (response.status_code, response.json()) == (503, {"status": "unavailable"})
    assert "service-role-SECRET" not in caplog.text


def test_it_is_not_ready_without_database_settings():
    response = TestClient(app).get(READY)

    assert (response.status_code, response.json()) == (503, {"status": "unavailable"})


def test_it_answers_during_maintenance(database, monkeypatch):
    database.respond(200, json=[])
    monkeypatch.setattr(
        maintenance,
        "current_state",
        lambda: pytest.fail("the readiness check must not ask for the maintenance state"),
    )

    assert TestClient(app).get(READY).status_code == 200
