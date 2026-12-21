from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api import dependencies
from policydesk_api.api.v1.router import api_router
from policydesk_api.schemas.notifications import NotificationRulesInput
from policydesk_api.services import notifications
from tests.unit.conftest import make_user


def test_notification_preferences_default_to_enabled():
    class EmptyPreferences:
        data = []

        def table(self, name):
            assert name == "user_notification_preferences"
            return self

        def select(self, fields):
            return self

        def in_(self, field, ids):
            assert field == "user_id" and ids == [user.id]
            return self

        def execute(self):
            return self

    user = dependencies.AuthenticatedUser(
        str(uuid4()), "member@example.test", "Member", "test-token", EmptyPreferences()
    )
    app = FastAPI()
    app.include_router(api_router)
    app.dependency_overrides[dependencies.get_current_user] = lambda: user

    response = TestClient(app).get("/me/notifications/preferences")

    assert response.status_code == 200
    assert response.json() == {
        "app": True,
        "workspace": True,
        "account": True,
        "lockedCategories": ["account"],
    }


def test_enabling_a_rule_requires_an_explicit_recipient(monkeypatch):
    monkeypatch.setattr(notifications, "require_owner", Mock())
    monkeypatch.setattr(notifications, "get_admin_client", object)
    monkeypatch.setattr(notifications.repo, "list_rules", Mock(return_value=[]))
    write = Mock()
    monkeypatch.setattr(notifications.repo, "upsert_rules", write)
    payload = NotificationRulesInput(
        rules=[{"type": "workspace.github_sync_failed", "enabled": True, "roles": []}]
    )

    with pytest.raises(HTTPException) as error:
        notifications.put_workspace_rules(make_user("owner"), str(uuid4()), payload)

    assert error.value.status_code == 422
    write.assert_not_called()
