from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from policydesk_api.api import dependencies
from policydesk_api.api.v1.router import api_router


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
