"""Claiming a GitHub installation: one workspace wins, the other gets a clear conflict."""

import pytest
from postgrest.exceptions import APIError

from policydesk_api.integrations.github import Installation
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.services import repository_connections as connections

INSTALLATION = Installation(
    id=98608197401, account_login="octo-verify", account_type="Organization", suspended=False
)


def duplicate() -> APIError:
    return APIError(
        {"code": "23505", "message": "duplicate key repository_connections_installation_unique"}
    )


@pytest.fixture
def fresh_workspace(monkeypatch):
    """No stale rows for the account; inserts go through unless scripted otherwise."""
    monkeypatch.setattr(repository, "list_connection_rows", lambda admin, workspace_id: [])
    monkeypatch.setattr(
        repository, "insert_connection_row", lambda admin, values: dict(values, id="c-1")
    )
    monkeypatch.setattr(repository, "get_connection_by_installation", lambda admin, iid: None)
    monkeypatch.setattr(
        repository,
        "update_connection_row",
        lambda admin, cid, ws, values: dict(values, id=cid),
    )
    monkeypatch.setattr(connections, "get_admin_client", lambda: object())


@pytest.mark.parametrize(("suspended", "status"), [(False, "active"), (True, "suspended")])
def test_an_unclaimed_installation_is_claimed_by_one_insert(fresh_workspace, suspended, status):
    installation = Installation(
        id=INSTALLATION.id,
        account_login=INSTALLATION.account_login,
        account_type="User",
        suspended=suspended,
    )

    row = connections._save_connection("w-1", "u-1", installation)

    assert (row["workspace_id"], row["installation_id"], row["status"]) == (
        "w-1",
        installation.id,
        status,
    )
    assert (row["account_login"], row["account_type"], row["connected_by"]) == (
        installation.account_login,
        "User",
        "u-1",
    )


def test_an_installation_claimed_by_another_workspace_is_a_conflict(fresh_workspace, monkeypatch):
    def claim_lost(admin, values):
        raise duplicate()

    monkeypatch.setattr(repository, "insert_connection_row", claim_lost)
    monkeypatch.setattr(
        repository,
        "get_connection_by_installation",
        lambda admin, iid: {"id": "c-1", "workspace_id": "w-2"},
    )

    with pytest.raises(connections.CallbackRejected) as rejected:
        connections._save_connection("w-1", "u-1", INSTALLATION)

    assert rejected.value.reason == "already_connected"


def test_reconnecting_your_own_installation_refreshes_your_row(fresh_workspace, monkeypatch):
    updates = []

    def claim_lost(admin, values):
        raise duplicate()

    monkeypatch.setattr(repository, "insert_connection_row", claim_lost)
    monkeypatch.setattr(
        repository,
        "get_connection_by_installation",
        lambda admin, iid: {"id": "c-1", "workspace_id": "w-1"},
    )
    monkeypatch.setattr(
        repository,
        "update_connection_row",
        lambda admin, cid, ws, values: updates.append((cid, ws)) or dict(values, id=cid),
    )

    row = connections._save_connection("w-1", "u-1", INSTALLATION)

    assert updates == [("c-1", "w-1")]
    assert (row["id"], row["workspace_id"]) == ("c-1", "w-1")


def test_a_conflict_with_a_vanished_row_is_retried_and_then_won(fresh_workspace, monkeypatch):
    attempts = []

    def claim_lost_once(admin, values):
        attempts.append(dict(values))
        if len(attempts) == 1:
            raise duplicate()
        return dict(values, id="c-2")

    monkeypatch.setattr(repository, "insert_connection_row", claim_lost_once)
    # The conflicting row was disconnected before it could be read.

    row = connections._save_connection("w-1", "u-1", INSTALLATION)

    assert len(attempts) == 2
    assert (row["id"], row["workspace_id"]) == ("c-2", "w-1")


def test_a_claim_that_keeps_failing_ends_in_a_conflict(fresh_workspace, monkeypatch):
    attempts = []

    def always_lost(admin, values):
        attempts.append(dict(values))
        raise duplicate()

    monkeypatch.setattr(repository, "insert_connection_row", always_lost)

    with pytest.raises(connections.CallbackRejected) as rejected:
        connections._save_connection("w-1", "u-1", INSTALLATION)

    assert rejected.value.reason == "already_connected"
    assert len(attempts) == 3, "the claim is retried a bounded number of times"


def test_a_reconnect_whose_row_vanishes_is_retried_then_refused(fresh_workspace, monkeypatch):
    def always_lost(admin, values):
        raise duplicate()

    monkeypatch.setattr(repository, "insert_connection_row", always_lost)
    monkeypatch.setattr(
        repository,
        "get_connection_by_installation",
        lambda admin, iid: {"id": "c-1", "workspace_id": "w-1"},
    )
    monkeypatch.setattr(repository, "update_connection_row", lambda admin, cid, ws, values: None)

    with pytest.raises(connections.CallbackRejected) as rejected:
        connections._save_connection("w-1", "u-1", INSTALLATION)

    assert rejected.value.reason == "already_connected"


def test_an_older_installation_of_the_same_account_is_cleaned_up_first(
    fresh_workspace, monkeypatch
):
    deleted = []
    monkeypatch.setattr(
        repository,
        "list_connection_rows",
        lambda admin, workspace_id: [
            {"id": "c-old", "account_login": INSTALLATION.account_login, "installation_id": 1}
        ],
    )
    monkeypatch.setattr(
        repository,
        "delete_connection_row",
        lambda admin, cid, ws: deleted.append((cid, ws)) or True,
    )

    connections._save_connection("w-1", "u-1", INSTALLATION)

    assert deleted == [("c-old", "w-1")]


def test_a_newer_installation_of_the_same_account_is_kept(fresh_workspace, monkeypatch):
    deleted = []
    monkeypatch.setattr(
        repository,
        "list_connection_rows",
        lambda admin, workspace_id: [
            {
                "id": "c-same",
                "account_login": INSTALLATION.account_login,
                "installation_id": INSTALLATION.id,
            }
        ],
    )
    monkeypatch.setattr(
        repository,
        "delete_connection_row",
        lambda admin, cid, ws: deleted.append((cid, ws)) or True,
    )

    connections._save_connection("w-1", "u-1", INSTALLATION)

    assert deleted == []
