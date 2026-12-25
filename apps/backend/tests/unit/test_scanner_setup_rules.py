"""Availability, the missing-permission fix and the webhook wiring of the scanner setup."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from policydesk_api.integrations.github import Installation
from policydesk_api.services import github_webhooks, scanner_setup

CONNECTION = {"installation_id": 5, "account_login": "acme", "account_type": "Organization"}
REPO = {"id": "r", "owner": "acme", "name": "web"}


@pytest.mark.parametrize(
    ("owner", "public", "blocked"),
    [
        ("SenoirProject-MUICT", False, False),
        ("senoirproject-muict", False, False),
        ("acme", False, True),
        ("acme", True, False),
    ],
)
def test_the_private_scanner_only_works_inside_its_own_organization(
    monkeypatch, owner, public, blocked
):
    monkeypatch.setattr(
        scanner_setup, "get_settings", lambda: SimpleNamespace(scanner_action_public=public)
    )
    reason = scanner_setup.action_unavailable_reason({"owner": owner})
    assert (reason is not None) is blocked
    assert reason is None or reason == "Scanner setup isn’t available for this repository yet."


def app_with(installation: dict, app_permissions: dict) -> Mock:
    app = Mock()
    app.get_installation.return_value = Installation(5, "acme", "Organization", False, installation)
    app.get_app_info.return_value = SimpleNamespace(
        permissions=app_permissions, settings_url="https://github.com/settings/apps/policy-desk"
    )
    app.installation_settings_url.return_value = (
        "https://github.com/organizations/acme/settings/installations/5"
    )
    return app


FULL = {"contents": "write", "pull_requests": "write", "workflows": "write"}


def test_nothing_is_missing_when_the_installation_has_all_three_permissions(monkeypatch):
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app_with(FULL, FULL))
    assert scanner_setup.missing_permissions(CONNECTION, REPO) is None


def test_an_owner_must_approve_when_the_app_already_asks_for_workflows(monkeypatch):
    installed = {"contents": "write", "pull_requests": "write"}
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app_with(installed, FULL))
    fix = scanner_setup.missing_permissions(CONNECTION, REPO)
    assert fix["code"] == "permission_missing"
    assert fix["missing"] == ["workflows"] and fix["grant"] == ["Workflows: Read and write"]
    assert fix["fixed_by"] == "owner" and fix["url"].endswith("/installations/5")
    assert fix["fallback"] == "copy_files"
    # The App already exists, under whatever name GitHub has for it.
    assert "for your GitHub App" in fix["fix"] and "Policy Desk" not in fix["fix"]


def test_the_platform_owner_must_add_it_first_when_the_app_does_not_ask(monkeypatch):
    installed = {"contents": "write", "pull_requests": "write"}
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app_with(installed, installed))
    fix = scanner_setup.missing_permissions(CONNECTION, REPO)
    assert fix["fixed_by"] == "operator" and fix["url"].endswith("/settings/apps/policy-desk")


def test_the_platform_owner_is_named_after_the_product(monkeypatch):
    installed = {"contents": "write", "pull_requests": "write"}
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app_with(installed, installed))
    fix = scanner_setup.missing_permissions(CONNECTION, REPO)
    assert fix["fix"].startswith("Ask the Zentra platform owner")


def test_the_setup_pull_request_and_its_commit_say_zentra():
    assert scanner_setup.PR_TITLE == "Set up Zentra skill scanning"
    assert scanner_setup.COMMIT_MESSAGE == "Set up Zentra skill scanning"


def test_a_read_only_permission_counts_as_missing(monkeypatch):
    installed = {"contents": "read", "pull_requests": "write", "workflows": "write"}
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app_with(installed, FULL))
    assert scanner_setup.missing_permissions(CONNECTION, REPO)["missing"] == ["contents"]


def test_a_github_failure_while_reading_permissions_is_a_502(monkeypatch):
    from policydesk_api.integrations.github import GitHubError

    app = Mock()
    app.get_installation.side_effect = GitHubError("GitHub could not be reached.")
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app)
    with pytest.raises(HTTPException) as error:
        scanner_setup.missing_permissions(CONNECTION, REPO)
    assert error.value.status_code == 502


def test_a_pull_request_event_on_the_setup_pr_records_how_it_ended(monkeypatch):
    connection = {"id": "c", "status": "active", "installation_id": 5}
    repo = {"id": "r", "connection_id": "c", "is_linked": True}
    monkeypatch.setattr(github_webhooks, "_connection_for", lambda *_: connection)
    monkeypatch.setattr(
        github_webhooks.repository, "get_repository_by_provider_id", lambda *_: repo
    )
    monkeypatch.setattr(github_webhooks.scanner_setup, "is_open_setup_pull", lambda *_: True)
    client = object()
    monkeypatch.setattr(github_webhooks.scanner_setup, "client_for", lambda *_: client)
    sync = Mock()
    monkeypatch.setattr(github_webhooks.scanner_setup, "sync_pull_request", sync)
    monkeypatch.setattr(github_webhooks.repository_sync, "refresh_pull_request", Mock())
    admin = object()
    payload = {"repository": {"id": 1}, "number": 7, "pull_request": {"number": 7}}
    assert github_webhooks.HANDLERS["pull_request"][1](admin, payload) == "processed"
    sync.assert_called_once_with(admin, repo, client, 7)


def test_other_pull_requests_do_not_start_a_setup_sync(monkeypatch):
    connection = {"id": "c", "status": "active", "installation_id": 5}
    repo = {"id": "r", "connection_id": "c", "is_linked": True}
    monkeypatch.setattr(github_webhooks, "_connection_for", lambda *_: connection)
    monkeypatch.setattr(
        github_webhooks.repository, "get_repository_by_provider_id", lambda *_: repo
    )
    monkeypatch.setattr(github_webhooks.scanner_setup, "is_open_setup_pull", lambda *_: False)
    sync = Mock()
    monkeypatch.setattr(github_webhooks.scanner_setup, "sync_pull_request", sync)
    monkeypatch.setattr(github_webhooks.repository_sync, "refresh_pull_request", Mock())
    github_webhooks.HANDLERS["pull_request"][1](object(), {"repository": {"id": 1}, "number": 3})
    sync.assert_not_called()


def test_setup_endpoints_are_documented():
    from policydesk_api.main import app

    paths = app.openapi()["paths"]
    root = "/api/v1/repositories/{repository_id}/scanner/setup"
    assert "get" in paths[root]
    assert "get" in paths[f"{root}/suggestions"] and "post" in paths[f"{root}/preview"]
    assert "409" in paths[f"{root}/pull-request"]["post"]["responses"]
    assert "get" in paths["/api/v1/scanner/versions"]
    assert set(paths["/api/v1/platform/scanner-versions"]) == {"post"}
    assert set(paths["/api/v1/platform/scanner-versions/{version}"]) == {"patch", "delete"}
