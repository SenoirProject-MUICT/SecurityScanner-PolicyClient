"""Error logs write only the error type or code, never full messages or request values."""

import logging
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from policydesk_api.api import api_key_auth
from policydesk_api.integrations.github import GitHubError
from policydesk_api.main import log_request_errors
from policydesk_api.services import github_app_setup, pull_requests, repository_sync

SECRET = "person@example.com secret-token-value"


def test_unhandled_request_error_logs_type_not_message(caplog):
    probe = FastAPI()
    probe.middleware("http")(log_request_errors)

    @probe.get("/boom")
    def boom():
        raise RuntimeError(SECRET)

    with caplog.at_level(logging.ERROR):
        response = TestClient(probe, raise_server_exceptions=False).get("/boom?token=query-secret")

    assert response.status_code == 500
    assert "RuntimeError" in caplog.text
    assert SECRET not in caplog.text
    assert "query-secret" not in caplog.text


def test_record_last_used_logs_type_not_message(monkeypatch, caplog):
    monkeypatch.setattr(api_key_auth, "get_admin_client", lambda: object())

    def fail(admin, key_id):
        raise RuntimeError(SECRET)

    monkeypatch.setattr(api_key_auth.repository, "touch_last_used", fail)

    with caplog.at_level(logging.WARNING):
        api_key_auth._record_last_used("key-1")

    assert "RuntimeError" in caplog.text
    assert SECRET not in caplog.text


def test_repository_sync_logs_type_not_message(monkeypatch, caplog):
    connection = {"id": "conn-1", "workspace_id": "ws-1", "installation_id": 1}

    def fail_github(_connection):
        raise GitHubError(SECRET)

    monkeypatch.setattr(repository_sync, "sync_connection", fail_github)

    with caplog.at_level(logging.WARNING):
        repository_sync.sync_new_connection(connection)

    assert "GitHubError" in caplog.text
    assert SECRET not in caplog.text


def test_pull_request_refresh_logs_type_not_message(monkeypatch, caplog):
    def fail_refresh(*_args):
        raise GitHubError(SECRET)

    monkeypatch.setattr(repository_sync, "refresh_pull_request", fail_refresh)
    target = SimpleNamespace(
        row={
            "id": "pr-1",
            "workspace_id": "ws-1",
            "number": 7,
            "state": "open",
            "head_sha": "a" * 40,
            "title": "old",
            "checks_state": "pending",
        },
        connection={},
        repository_row={},
    )
    overview = SimpleNamespace(state="open", head_sha="b" * 40, title="new", checks_state="pending")

    with caplog.at_level(logging.WARNING):
        pull_requests._store_if_changed(target, overview)

    assert "GitHubError" in caplog.text
    assert SECRET not in caplog.text


def test_github_app_setup_logs_type_not_message(monkeypatch, caplog):
    fake_app = SimpleNamespace(
        convert_manifest=lambda _code: (_ for _ in ()).throw(GitHubError(SECRET))
    )
    monkeypatch.setattr(github_app_setup, "get_github_app", lambda: fake_app)
    monkeypatch.setattr(github_app_setup, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        github_app_setup.repository, "consume_platform_setup_state", lambda *_args: True
    )
    monkeypatch.setattr(github_app_setup.platform_setup, "is_platform_owner", lambda _u: True)
    monkeypatch.setattr(github_app_setup, "record_user", lambda _u: None)
    monkeypatch.setattr(github_app_setup.credentials, "load_stored_app", lambda: None)
    monkeypatch.setattr(github_app_setup, "_server_configured", lambda: False)

    with caplog.at_level(logging.WARNING):
        outcome = github_app_setup._complete_for_platform({"n": "1", "u": "u-1"}, "code", None)

    assert outcome.reason == "github_error"
    assert "GitHubError" in caplog.text
    assert SECRET not in caplog.text
