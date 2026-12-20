"""Tests for external GET /api/v1/workspaces/{workspace_id}/policies and PolicyResponse schema."""

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.repositories import policies as policy_repository
from policydesk_api.schemas.policy import (
    PolicyEditableFields,
    PolicyInput,
    PolicyPageResponse,
    PolicyResponse,
)
from policydesk_api.services import policies as policies_service
from tests.unit.conftest import make_user

WORKSPACE_A = "00000000-0000-0000-0000-000000000001"
WORKSPACE_B = "00000000-0000-0000-0000-000000000002"

# Exact keys returned by the pre-refactor _map_policy for existing client routes.
EXPECTED_CLIENT_POLICY_KEYS = (
    "name",
    "description",
    "labels",
    "effectiveFrom",
    "effectiveUntil",
    "id",
    "workspaceId",
    "status",
    "ownerId",
    "createdBy",
    "createdAt",
    "updatedAt",
    "version",
    "submittedBy",
    "submittedAt",
)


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
        self.calls: list[tuple[str, str, str | None, int, int]] = []

    def list_policy_page(
        self,
        client,
        workspace_id: str,
        *,
        status: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        self.calls.append(("list_policy_page", workspace_id, status, limit, offset))
        matching = [
            dict(row)
            for row in self.rows
            if row["workspace_id"] == workspace_id and (status is None or row["status"] == status)
        ]
        return matching[offset : offset + limit], len(matching)


def test_list_policy_page_filters_active_and_paginates(monkeypatch):
    rows = [
        _row("p-active-1", WORKSPACE_A, "active"),
        _row("p-draft", WORKSPACE_A, "draft"),
        _row("p-pending", WORKSPACE_A, "pending"),
        _row("p-rejected", WORKSPACE_A, "rejected"),
        _row("p-inactive", WORKSPACE_A, "inactive"),
        _row("p-active-2", WORKSPACE_A, "active"),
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

    page = policies_service.list_policy_page(
        make_user("user-1"), WORKSPACE_A, status="active", limit=1, offset=1
    )

    assert checked == [(WORKSPACE_A, "user-1")]
    assert repo.calls == [("list_policy_page", WORKSPACE_A, "active", 1, 1)]
    assert page["limit"] == 1
    assert page["offset"] == 1
    assert page["total"] == 2
    assert [item["id"] for item in page["items"]] == ["p-active-2"]
    assert page["items"][0]["status"] == "active"
    assert page["items"][0]["createdByAvatarUrl"] is None


def test_list_policy_page_denies_non_member_before_querying(monkeypatch):
    repo = FakeRepo([_row("p-active", WORKSPACE_A, "active")])
    monkeypatch.setattr(policies_service, "repository", repo)

    def deny(_client, _ws, _uid):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(policies_service, "require_reviewer_or_above", deny)

    with pytest.raises(HTTPException) as exc:
        policies_service.list_policy_page(make_user("stranger"), WORKSPACE_A, status="active")

    assert exc.value.status_code == 403
    assert repo.calls == []


def test_repository_list_policy_page_applies_filters_order_and_range():
    calls: list[tuple] = []

    class FakeResponse:
        data = [_row("p-1", WORKSPACE_A, "active")]
        count = 1

    class FakeQuery:
        def select(self, *args, **kwargs):
            calls.append(("select", args, kwargs))
            return self

        def eq(self, column, value):
            calls.append(("eq", column, value))
            return self

        def order(self, column, desc=False):
            calls.append(("order", column, desc))
            return self

        def range(self, start, end):
            calls.append(("range", start, end))
            return self

        def execute(self):
            return FakeResponse()

    class FakeClient:
        def table(self, name):
            assert name == "policies"
            return FakeQuery()

    rows, total = policy_repository.list_policy_page(
        FakeClient(), WORKSPACE_A, status="active", limit=10, offset=20
    )

    assert len(rows) == 1
    assert total == 1
    assert ("select", ("*",), {"count": "exact"}) in calls
    assert ("eq", "workspace_id", WORKSPACE_A) in calls
    assert ("eq", "status", "active") in calls
    assert ("order", "updated_at", True) in calls
    assert ("order", "id", False) in calls
    assert ("range", 20, 29) in calls


def test_external_policies_route_requires_auth():
    client = TestClient(app)
    response = client.get(f"/api/v1/workspaces/{WORKSPACE_A}/policies", params={"status": "active"})
    assert response.status_code == 401
    assert "detail" in response.json()


def test_external_policies_route_validates_query_params():
    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    try:
        client = TestClient(app)
        base = f"/api/v1/workspaces/{WORKSPACE_A}/policies"
        assert client.get(base, params={"status": "enabled"}).status_code == 422
        assert client.get(base, params={"limit": 0}).status_code == 422
        assert client.get(base, params={"limit": 201}).status_code == 422
        assert client.get(base, params={"offset": -1}).status_code == 422
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_external_policies_route_returns_paginated_active_policies(monkeypatch):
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
        response = client.get(
            f"/api/v1/workspaces/{WORKSPACE_A}/policies",
            params={"status": "active", "limit": 25, "offset": 0},
        )
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 200
    body = response.json()
    assert body["limit"] == 25
    assert body["offset"] == 0
    assert body["total"] == 1
    assert [item["id"] for item in body["items"]] == ["p-active"]
    assert body["items"][0]["workspaceId"] == WORKSPACE_A
    assert body["items"][0]["status"] == "active"
    assert body["items"][0]["name"] == "Policy p-active"


def test_external_policies_route_propagates_forbidden_for_non_member(monkeypatch):
    def deny(_client, _ws, _uid):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(policies_service, "require_reviewer_or_above", deny)
    app.dependency_overrides[get_current_user] = lambda: make_user("stranger")
    try:
        client = TestClient(app)
        response = client.get(
            f"/api/v1/workspaces/{WORKSPACE_A}/policies", params={"status": "active"}
        )
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 403
    assert response.json() == {"detail": "You are not an active member of this workspace."}


def test_openapi_documents_external_route_separately_and_leaves_client_routes_untouched():
    schema = app.openapi()
    assert "/api/v1/policies/enabled" not in schema["paths"]

    operation = schema["paths"]["/api/v1/workspaces/{workspace_id}/policies"]["get"]
    assert operation["tags"] == ["external"]
    assert operation["summary"]
    assert "api keys coming; see follow-up" in operation["description"].lower()
    for code in ("400", "401", "403"):
        assert code in operation["responses"]
        err_ref = operation["responses"][code]["content"]["application/json"]["schema"]["$ref"]
        assert err_ref.endswith("/ErrorResponse")

    ok_ref = operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert ok_ref.endswith("/PolicyPageResponse")

    page_schema = schema["components"]["schemas"]["PolicyPageResponse"]
    assert set(page_schema["properties"]) == {"items", "limit", "offset", "total"}
    assert page_schema["properties"]["items"]["items"]["$ref"].endswith("/PolicyResponse")

    policy_schema = schema["components"]["schemas"]["PolicyResponse"]
    expected_props = {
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
    assert set(policy_schema["properties"]) == expected_props
    for prop_name, prop_def in policy_schema["properties"].items():
        assert prop_def.get("description"), f"PolicyResponse.{prop_name} should have a description"


def test_existing_client_map_policy_response_is_pinned():
    mapped = policies_service._map_policy(
        _row(
            "p-1",
            description=None,
            labels=None,
            owner_id=None,
            created_by=None,
            version=None,
        )
    )
    assert tuple(mapped.keys()) == EXPECTED_CLIENT_POLICY_KEYS
    assert mapped["id"] == "p-1"
    assert mapped["workspaceId"] == WORKSPACE_A
    assert mapped["description"] == ""
    assert mapped["labels"] == []
    assert mapped["status"] == "active"
    assert mapped["effectiveFrom"] is None
    assert mapped["effectiveUntil"] is None
    assert mapped["ownerId"] == ""
    assert mapped["createdBy"] == ""
    assert mapped["createdAt"] == "2026-01-01T00:00:00+00:00"
    assert mapped["updatedAt"] == "2026-01-02T00:00:00+00:00"
    assert mapped["version"] == 1
    assert mapped["submittedBy"] is None
    assert mapped["submittedAt"] is None
    assert "createdByAvatarUrl" not in mapped


def test_policy_editable_fields_is_shared_single_source_of_truth():
    editable = set(PolicyEditableFields.model_fields)
    assert editable <= set(PolicyInput.model_fields)
    assert editable <= set(PolicyResponse.model_fields)
    assert editable <= set(
        PolicyPageResponse.model_fields["items"].annotation.__args__[0].model_fields
    )
    assert set(policies_service.MATERIAL_FIELDS) == editable
