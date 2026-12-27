"""Creating a workspace follows the registration settings, which the database decides."""

import httpx
import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import feature_flags, workspace_members
from tests.unit.conftest import make_user

UNREADABLE = [
    APIError({"code": "PGRST202", "message": "function not found"}),
    httpx.ConnectError("database is down"),
    RuntimeError("not configured"),
]


@pytest.fixture
def client(monkeypatch):
    user = make_user("member")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user)
    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: [])
    return TestClient(app), user


class RpcAdmin:
    """The only thing creation may do with the database is call one function."""

    def __init__(self, outcome):
        self.outcome, self.calls = outcome, []

    def rpc(self, name, params):
        self.calls.append((name, params))
        return self

    def execute(self):
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return type("Response", (), {"data": self.outcome})()


def create(client, monkeypatch, outcome):
    admin = RpcAdmin(outcome)
    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: admin)
    response = client.post(
        "/api/v1/workspace-members", json={"action": "create-workspace", "name": " Team "}
    )
    return response, admin


def test_a_workspace_and_its_owner_are_created_by_one_call(client, monkeypatch):
    http, user = client
    response, admin = create(
        http,
        monkeypatch,
        {"result": "created", "workspaceId": "ws-1", "name": "Team", "isDefault": True},
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "workspace": {"workspaceId": "ws-1", "name": "Team", "role": "owner", "isDefault": True}
    }
    assert admin.calls == [
        (
            "create_workspace",
            {
                "p_user_id": user.id,
                "p_email": user.email,
                "p_display_name": user.name,
                "p_name": "Team",
            },
        )
    ]


@pytest.mark.parametrize(
    ("outcome", "status", "code"),
    [
        ({"result": "closed"}, 403, "workspace_creation_closed"),
        (APIError({"code": "23505", "message": "one default"}), 409, "workspace_create_conflict"),
        *[(error, 503, "temporarily_unavailable") for error in UNREADABLE],
    ],
)
def test_a_refused_or_failed_creation_says_so_with_a_stable_code(
    client, monkeypatch, outcome, status, code
):
    response, _ = create(client[0], monkeypatch, outcome)

    assert response.status_code == status, response.text
    assert response.json()["code"] == code
    assert isinstance(response.json()["detail"], str)


@pytest.mark.parametrize("allowed", [True, False])
def test_features_say_whether_you_may_create_a_workspace(client, monkeypatch, allowed):
    http, user = client
    asked = []
    monkeypatch.setattr(
        feature_flags.repository,
        "rpc",
        lambda name, **params: asked.append((name, params)) or allowed,
    )

    assert http.get("/api/v1/features").json()["canCreateWorkspace"] is allowed
    assert asked == [("can_create_workspace", {"p_user_id": user.id})]


@pytest.mark.parametrize("error", UNREADABLE)
def test_features_say_no_when_the_setting_cannot_be_read(client, monkeypatch, error):
    def unreadable(name, **params):
        raise error

    monkeypatch.setattr(feature_flags.repository, "rpc", unreadable)

    response = client[0].get("/api/v1/features")

    assert response.status_code == 200
    assert response.json()["canCreateWorkspace"] is False


def test_a_database_failure_is_logged_without_the_row_it_refused(client, monkeypatch, caplog):
    error = APIError(
        {"code": "23502", "message": "null value", "details": "Failing row contains (ada@x.test)."}
    )

    create(client[0], monkeypatch, error)

    assert "23502" in caplog.text
    assert "ada@x.test" not in caplog.text
