"""Tests for GET /api/v1/policies/enabled and the single-source-of-truth PolicyResponse schema."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.repositories import policies as policy_repository
from policydesk_api.schemas.policy import PolicyEditableFields, PolicyInput, PolicyResponse
from policydesk_api.services import policies as policies_service
from tests.unit.conftest import make_user

WORKSPACE_A = "00000000-0000-0000-0000-000000000001"
WORKSPACE_B = "00000000-0000-0000-0000-000000000002"


def _row(policy_id: str, workspace_id: str = WORKSPACE_A, status: str = "active", **overrides):
    row = {
        "id": policy_id,
        "workspace_id": workspace_id,
        "name": f"Policy {policy_id}",
        "description": "Enforce security rule",
        "labels": ["security"],
        "status": status,
        "effective_from": None,
        "effective_until": None,
        "owner_id": "user-1",
        "created_by": "Ada",
        "created_at": "2026-01-01T00:00:00+00:00",
        "updated_at": "2026-01-02T00:00:00+00:00",
        "version": 1,
        "submitted_by": None,
        "submitted_at": None,
    }
    row.update(overrides)
    return row


class FakeRepo:
    def __init__(self, rows: list[dict]) -> None:
        self.rows = rows
        self.calls: list[tuple[str, str]] = []

    def list_enabled_policy_rows(self, client, workspace_id: str) -> list[dict]:
        self.calls.append(("list_enabled_policy_rows", workspace_id))
        return [
            dict(row)
            for row in self.rows
            if row["workspace_id"] == workspace_id and row["status"] == "active"
        ]


def test_list_enabled_policies_returns_only_active_in_workspace(monkeypatch):
    rows = [
        _row("p-active", WORKSPACE_A, "active"),
        _row("p-draft", WORKSPACE_A, "draft"),
        _row("p-pending", WORKSPACE_A, "pending"),
        _row("p-rejected", WORKSPACE_A, "rejected"),
        _row("p-inactive", WORKSPACE_A, "inactive"),
        _row("p-other-ws", WORKSPACE_B, "active"),
    ]
    repo = FakeRepo(rows)
    checked: list[tuple[str, str]] = []

    monkeypatch.setattr(policies_service, "repository", repo)
    monkeypatch.setattr(policies_service, "get_admin_client", object)
    monkeypatch.setattr(
        policies_service,
        "require_reviewer_or_above",
        lambda _client, ws, uid: checked.append((ws, uid)),
    )
    monkeypatch.setattr(
        policies_service,
        "add_avatar_urls",
        lambda _admin, items, id_key, out_key: [{**item, out_key: None} for item in items],
    )

    result = policies_service.list_enabled_policies(make_user("user-1"), WORKSPACE_A)

    assert checked == [(WORKSPACE_A, "user-1")]
    assert repo.calls == [("list_enabled_policy_rows", WORKSPACE_A)]
    assert [item["id"] for item in result] == ["p-active"]
    assert result[0]["status"] == "active"
    assert result[0]["createdByAvatarUrl"] is None


def test_list_enabled_policies_denies_non_member_before_querying(monkeypatch):
    repo = FakeRepo([_row("p-active", WORKSPACE_A, "active")])
    monkeypatch.setattr(policies_service, "repository", repo)

    def deny(_client, _ws, _uid):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(policies_service, "require_reviewer_or_above", deny)

    with pytest.raises(HTTPException) as exc:
        policies_service.list_enabled_policies(make_user("stranger"), WORKSPACE_A)

    assert exc.value.status_code == 403
    assert repo.calls == []


def test_list_enabled_policy_rows_filters_by_workspace_and_active_status(monkeypatch):
    filters: list[tuple[str, object]] = []
    orders: list[tuple[str, bool]] = []

    class FakeQuery:
        def select(self, *_args):
            return self

        def eq(self, column, value):
            filters.append((column, value))
            return self

        def order(self, column, desc=False):
            orders.append((column, desc))
            return self

    class FakeClient:
        def table(self, name):
            assert name == "policies"
            return FakeQuery()

    monkeypatch.setattr(policy_repository, "fetch_all_rows", lambda build: (build(), [])[1])

    policy_repository.list_enabled_policy_rows(FakeClient(), WORKSPACE_A)

    assert ("workspace_id", WORKSPACE_A) in filters
    assert ("status", "active") in filters
    assert ("updated_at", True) in orders
    assert ("id", False) in orders


def test_enabled_policies_route_requires_auth():
    client = TestClient(app)
    response = client.get("/api/v1/policies/enabled", params={"workspace_id": WORKSPACE_A})
    assert response.status_code == 401


def test_enabled_policies_route_requires_workspace_id():
    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    try:
        client = TestClient(app)
        assert client.get("/api/v1/policies/enabled").status_code == 422
        assert (
            client.get("/api/v1/policies/enabled", params={"workspace_id": ""}).status_code == 422
        )
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_enabled_policies_route_returns_enabled_policies_and_scopes_workspace(monkeypatch):
    rows = [
        _row("p-active", WORKSPACE_A, "active"),
        _row("p-inactive", WORKSPACE_A, "inactive"),
        _row("p-draft", WORKSPACE_A, "draft"),
        _row("p-other", WORKSPACE_B, "active"),
    ]
    repo = FakeRepo(rows)
    monkeypatch.setattr(policies_service, "repository", repo)
    monkeypatch.setattr(policies_service, "get_admin_client", object)
    monkeypatch.setattr(policies_service, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(
        policies_service,
        "add_avatar_urls",
        lambda _admin, items, id_key, out_key: [{**item, out_key: None} for item in items],
    )

    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    try:
        client = TestClient(app)
        response = client.get("/api/v1/policies/enabled", params={"workspace_id": WORKSPACE_A})
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 200
    body = response.json()
    assert [item["id"] for item in body] == ["p-active"]
    assert body[0]["workspaceId"] == WORKSPACE_A
    assert body[0]["status"] == "active"
    assert body[0]["name"] == "Policy p-active"


def test_enabled_policies_route_propagates_forbidden_for_non_member(monkeypatch):
    def deny(_client, _ws, _uid):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(policies_service, "require_reviewer_or_above", deny)
    app.dependency_overrides[get_current_user] = lambda: make_user("stranger")
    try:
        client = TestClient(app)
        response = client.get("/api/v1/policies/enabled", params={"workspace_id": WORKSPACE_A})
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 403


def test_openapi_documents_enabled_policies_with_policy_response_schema():
    schema = app.openapi()
    operation = schema["paths"]["/api/v1/policies/enabled"]["get"]

    assert operation["summary"]
    assert operation["description"]
    assert "401" in operation["responses"]
    assert "403" in operation["responses"]

    ok_schema = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert ok_schema["type"] == "array"
    assert ok_schema["items"]["$ref"].endswith("/PolicyResponse")

    policy_schema = schema["components"]["schemas"]["PolicyResponse"]
    assert set(policy_schema["properties"]) == {
        "id",
        "workspaceId",
        "name",
        "description",
        "labels",
        "status",
        "effectiveFrom",
        "effectiveUntil",
        "ownerId",
        "createdBy",
        "createdByAvatarUrl",
        "createdAt",
        "updatedAt",
        "version",
        "submittedBy",
        "submittedAt",
    }
    for prop_name, prop_def in policy_schema["properties"].items():
        assert prop_def.get("description"), f"PolicyResponse.{prop_name} should have a description"

    # GET /api/v1/policies also uses PolicyResponse
    list_ok = schema["paths"]["/api/v1/policies"]["get"]["responses"]["200"]["content"][
        "application/json"
    ]["schema"]
    assert list_ok["items"]["$ref"].endswith("/PolicyResponse")


def test_policy_response_coerces_nullable_db_defaults():
    policy = PolicyResponse.model_validate(
        _row(
            "p-1",
            description=None,
            labels=None,
            owner_id=None,
            created_by=None,
            version=None,
        )
    )
    dumped = policy.model_dump(by_alias=True, exclude={"created_by_avatar_url"})
    assert dumped["description"] == ""
    assert dumped["labels"] == []
    assert dumped["ownerId"] == ""
    assert dumped["createdBy"] == ""
    assert dumped["version"] == 1
    assert "createdByAvatarUrl" not in dumped


def test_policy_editable_fields_is_shared_single_source_of_truth():
    editable = set(PolicyEditableFields.model_fields)
    assert editable <= set(PolicyInput.model_fields)
    assert editable <= set(PolicyResponse.model_fields)
    assert set(policies_service.MATERIAL_FIELDS) == editable
