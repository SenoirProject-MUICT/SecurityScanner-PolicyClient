"""While the update helper runs a server install, only health and update progress answer."""

import json
import os
import time
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import health
from policydesk_api.main import app
from policydesk_api.services import maintenance, platform_setup
from tests.unit.conftest import make_user
from tests.unit.test_job_runner import harness, offline_ready  # noqa: F401
from tests.unit.test_server_settings import SERVER, STRANGER

TOKEN = "update-token-for-tests"
PROGRESS = "/api/v1/updates/progress"
REFUSED = [
    ("GET", "/api/v1/platform/me"),
    ("GET", "/api/v1/platform/update"),
    ("POST", "/api/v1/platform/update"),
    ("GET", "/api/v1/updates"),
    ("GET", "/api/v1/updates/history"),
    ("GET", "/api/v1/workspaces"),
    ("POST", "/api/v1/auth/sign-in"),
    ("POST", "/api/v1/auth/refresh"),
    ("POST", "/api/v1/auth/sign-out"),
    ("POST", "/api/v1/integrations/github/webhook"),
    ("GET", "/api/v1/integrations/github/app/callback"),
    ("GET", "/api/v1/maintenance"),
    ("GET", "/api/v1/auth/capabilities"),
    ("GET", "/api/v1/features/public"),
    ("GET", "/api/v1/setup"),
    ("GET", "/api/v1/no-such-route"),
    ("GET", "/"),
]


def status(**changes) -> dict:
    return {
        "token": TOKEN,
        "from": "0.2.0",
        "to": "0.3.0",
        "state": "running",
        "paused": True,
        "startedAt": "2026-12-28T03:00:00.000Z",
        "steps": [{"id": "backup", "label": "Back up your data", "state": "running"}],
        "message": "",
        "log": ["Backing up"],
        "rolledBack": False,
    } | changes


@pytest.fixture
def folder(tmp_path, settings_env):
    """A server install and the folder it shares with the update helper."""
    settings_env(**SERVER, update_dir=str(tmp_path))
    return tmp_path


def write(folder, data, name="status.json", age: float = 0):
    path = folder / name
    path.write_text(data if isinstance(data, str) else json.dumps(data), "utf-8")
    changed = time.time() - age
    os.utime(path, (changed, changed))


def client() -> TestClient:
    return TestClient(app, client=(STRANGER, 5000))


def assert_refused(response):
    assert response.status_code == 503
    assert response.json() == {
        "detail": {
            "reason": "updating",
            "message": "Zentra is updating. It will be back in a few minutes.",
        }
    }
    assert int(response.headers["retry-after"]) > 0


@pytest.fixture
def no_database(monkeypatch):
    """Fail the test if anything asks for the maintenance state, which lives in the database."""

    def fail(*_args, **_kwargs):
        raise AssertionError("the database was asked")

    monkeypatch.setattr(maintenance, "current_state", fail)


@pytest.mark.parametrize(("method", "path"), REFUSED)
def test_every_other_request_is_refused_without_the_database(folder, no_database, method, path):
    write(folder, status())

    assert_refused(client().request(method, path, json={}))


def test_the_platform_owner_is_refused_too(folder, no_database, monkeypatch):
    write(folder, status())
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: True)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: make_user("owner"))

    assert_refused(client().get("/api/v1/platform/update", headers={"Authorization": "Bearer t"}))


def test_the_refusal_can_be_read_by_the_web_client(folder):
    write(folder, status())

    response = client().get("/api/v1/workspaces", headers={"Origin": "http://localhost:5173"})

    assert_refused(response)
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "Retry-After" in response.headers["access-control-expose-headers"]


def test_health_answers_during_the_pause(folder, monkeypatch):
    async def no_answer():
        return False

    monkeypatch.setattr(health, "_database_answers", no_answer)
    write(folder, status())

    assert client().get("/api/v1/health").json() == {"status": "ok"}
    assert client().get("/api/v1/health/ready").json() == {"status": "unavailable"}


def test_progress_is_read_from_anywhere_with_the_token_and_shows_only_known_fields(folder):
    step = {"id": "download", "label": "Download the release", "state": "running"}
    write(
        folder,
        status(
            steps=[step | {"detail": "420 of 910 MB", "path": "/var/lib/zentra"}],
            backup="/var/backups/zentra/1",
            previous={"commit": "abc"},
            askedBy="owner@example.com",
        ),
    )

    response = client().get(PROGRESS, headers={"X-Update-Token": TOKEN})

    assert response.status_code == 200
    assert response.json() == {
        "state": "running",
        "from": "0.2.0",
        "to": "0.3.0",
        "steps": [step | {"detail": "420 of 910 MB"}],
        "message": "",
        "log": ["Backing up"],
        "rolledBack": False,
        "installKind": "server",
        "paused": True,
        "startedAt": "2026-12-28T03:00:00.000Z",
    }


@pytest.mark.parametrize("saved", [status(), status(token=""), status(token=7)])
def test_progress_stays_hidden_without_the_right_token(folder, saved):
    write(folder, saved)

    response = client().get(PROGRESS, headers={"X-Update-Token": "guess"})

    assert response.status_code == 404
    assert response.json() == {"detail": "No update is running."}


def test_an_asked_update_the_helper_has_not_started_is_waiting(folder):
    write(folder, {"version": "v0.3.0", "token": TOKEN, "askedBy": "x"}, name="request.json")
    # What the last update left behind, under another token.
    write(folder, status(token="older", state="succeeded", paused=False))

    response = client().get(PROGRESS, headers={"X-Update-Token": TOKEN})

    assert response.status_code == 200
    body = response.json()
    assert (body["state"], body["to"], body["paused"]) == ("waiting", "0.3.0", False)
    assert body["steps"] == []
    assert "askedBy" not in body and "token" not in body


@pytest.mark.parametrize(
    ("saved", "age"),
    [
        (status(paused=False), 0),
        (status(paused="false"), 0),
        ({"state": "running"}, 0),
        ("{ half written", 0),
        ("[]", 0),
        # The helper stopped writing: it crashed, or the server restarted without it.
        (status(), 16 * 60),
        # A clock that jumped back must not stretch the pause.
        (status(), -16 * 60),
    ],
)
def test_the_app_stays_open_or_opens_again(folder, saved, age):
    write(folder, saved, age=age)

    assert client().get("/api/v1/no-such-route").status_code == 404


def test_without_a_status_file_nothing_is_paused(folder):
    assert client().get("/api/v1/no-such-route").status_code == 404


def test_the_pause_holds_between_two_writes_of_the_helper(folder, no_database):
    write(folder, status(), age=14 * 60)

    assert_refused(client().get("/api/v1/workspaces"))


def test_a_copy_started_with_pnpm_start_is_never_paused(tmp_path, settings_env):
    settings_env(update_dir=str(tmp_path))
    write(tmp_path, status())

    assert client().get("/api/v1/no-such-route").status_code == 404
    # Its progress stays readable on this computer only.
    assert client().get(PROGRESS, headers={"X-Update-Token": TOKEN}).status_code == 404
    local = TestClient(app, base_url="http://localhost:8000", client=("127.0.0.1", 5000))
    body = local.get(PROGRESS, headers={"X-Update-Token": TOKEN}).json()
    assert (body["installKind"], body["paused"]) == ("trial", False)


def test_no_job_starts_during_the_pause(folder, tmp_path_factory):
    state = tmp_path_factory.mktemp("jobs")
    scheduler, clock, workers = harness(state, datetime(2026, 12, 28, 12))
    clock.advance(10)
    scheduler.tick()
    sender = scheduler.running["send_email"]
    started = len(workers)

    write(folder, status())
    clock.advance(3600)
    scheduler.tick()

    assert len(workers) == started
    # The mail sender is asked to finish, and is not started again while paused.
    sender.stdin.close.assert_called()
    sender.returncode = 0
    clock.advance(60)
    scheduler.tick()
    assert "send_email" not in scheduler.running

    write(folder, status(paused=False, state="succeeded"))
    clock.advance(60)
    scheduler.tick()
    assert "send_email" in scheduler.running
    assert len(workers) > started


@pytest.mark.parametrize(
    "saved",
    [
        status(state="rollback-failed", rolledBack=False, message="internal path /etc/zentra"),
        status(state="failed", rolledBack=False, message="restarting Zentra 0.2.0 did not finish"),
    ],
)
def test_unrecovered_paused_failure_reports_sanitized_rollback_failed_state(
    folder, no_database, saved
):
    write(folder, saved)

    response = client().get("/api/v1/workspaces")

    assert response.status_code == 503
    assert response.json() == {
        "detail": {
            "reason": "updating",
            "state": "rollback-failed",
            "message": "Zentra isn’t available right now.",
        }
    }
    assert "internal path" not in response.text
    assert "/etc/zentra" not in response.text
