"""Claiming a GitHub installation: what the service sends the database and what it does with the answer.

The rules themselves live in claim_repository_connection and are tested against the database in
tests/integration/test_github_connect.py.
"""

import pytest
from fastapi import HTTPException

from policydesk_api.integrations.github import Installation
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.services import repository_connections as connections

INSTALLATION = Installation(
    id=98608197401, account_login="octo-verify", account_type="Organization", suspended=False
)


def answering(monkeypatch, answer):
    sent = []
    monkeypatch.setattr(connections, "get_admin_client", object)
    monkeypatch.setattr(
        repository, "claim_connection", lambda admin, values: sent.append(values) or answer
    )
    return sent


@pytest.mark.parametrize(("suspended", "status"), [(False, "active"), (True, "suspended")])
def test_the_installation_is_claimed_in_one_call(monkeypatch, suspended, status):
    sent = answering(monkeypatch, {"outcome": "linked", "connection": {"id": "c-1"}})
    installation = Installation(
        id=INSTALLATION.id,
        account_login=INSTALLATION.account_login,
        account_type="User",
        suspended=suspended,
    )

    assert connections._save_connection("w-1", "u-1", installation) == {"id": "c-1"}
    assert sent == [
        {
            "workspace_id": "w-1",
            "installation_id": installation.id,
            "account_login": installation.account_login,
            "account_type": "User",
            "status": status,
            "connected_by": "u-1",
        }
    ]


def test_an_installation_claimed_by_another_workspace_is_a_conflict(monkeypatch):
    answering(monkeypatch, {"outcome": "claimed_elsewhere"})

    with pytest.raises(connections.CallbackRejected) as rejected:
        connections._save_connection("w-1", "u-1", INSTALLATION)

    assert rejected.value.reason == "already_connected"


def test_a_workspace_that_holds_another_account_is_told_to_disconnect_it(monkeypatch):
    answering(monkeypatch, {"outcome": "other_account", "account_login": "other-org"})

    with pytest.raises(HTTPException) as refused:
        connections._save_connection("w-1", "u-1", INSTALLATION)

    assert refused.value.status_code == 409
    assert "Disconnect other-org first, then connect octo-verify." in refused.value.detail
