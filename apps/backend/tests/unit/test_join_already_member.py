"""Joining with a code for a workspace the person is already in names that workspace."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.services import workspace_members as members


class Resp:
    def __init__(self, data):
        self.data = data


class AlreadyInQuery:
    def __init__(self, table: str) -> None:
        self.table = table

    def select(self, *_args):
        return self

    def eq(self, *_args):
        return self

    def maybe_single(self):
        return self

    def execute(self):
        if self.table == "workspace_join_codes":
            future = (datetime.now(UTC) + timedelta(days=1)).isoformat()
            return Resp(
                {"id": "jc-1", "workspace_id": "ws-1", "expires_at": future, "revoked_at": None}
            )
        return Resp({"id": "m-1", "status": "active"})


class AlreadyInAdmin:
    def table(self, name: str):
        return AlreadyInQuery(name)


def test_joining_a_workspace_you_are_in_names_that_workspace():
    user = type("User", (), {"id": "user-1", "email": "a@example.com", "name": "A"})()

    with pytest.raises(HTTPException) as refused:
        members._join_workspace(AlreadyInAdmin(), user, "PD-1111-2222-3333-4444-5555-6666")

    assert refused.value.status_code == 409
    assert refused.value.detail == "You already belong to this workspace."
    assert refused.value.workspace_id == "ws-1"


def test_the_409_response_body_carries_workspace_id_next_to_the_detail():
    @app.get("/_test/already-member")
    def _already():
        raise members.AlreadyMemberError("ws-9")

    response = TestClient(app).get("/_test/already-member")

    assert response.status_code == 409
    assert response.json() == {
        "detail": "You already belong to this workspace.",
        "workspaceId": "ws-9",
    }
