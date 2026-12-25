"""Tests for external GET /api/v1/workspaces/{workspace_id}/policies and PolicyResponse schema."""

from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.v1.routes import external_policies as external_routes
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
TODAY = "2026-12-20"

# Exact keys returned by the existing _map_policy for client routes.
EXPECTED_CLIENT_POLICY_KEYS = (
    "id",
    "workspaceId",
    "name",
    "description",
    "labels",
    "status",
    "severity",
    "effectiveFrom",
    "effectiveUntil",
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
        self.calls: list[tuple[str, str, str | None, str | None, int, int]] = []

    def list_policy_page(
        self,
        client,
        workspace_id: str,
        *,
        status: str | None = None,
        as_of: str | None = None,
        severity: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        self.calls.append(("list_policy_page", workspace_id, status, as_of, limit, offset))
        matching = []
        for row in self.rows:
            if row["workspace_id"] != workspace_id:
                continue
            if status is not None and row["status"] != status:
                continue
            if status == "active" and as_of is not None:
                if row["effective_from"] and row["effective_from"] > as_of:
                    continue
                if row["effective_until"] and row["effective_until"] < as_of:
                    continue
            matching.append(dict(row))
        return matching[offset : offset + limit], len(matching)


def test_list_policy_page_filters_active_effective_and_paginates(monkeypatch):
    rows = [
        _row("p-unbounded", WORKSPACE_A, "active"),
        _row("p-starts-today", WORKSPACE_A, "active", effective_from=TODAY),
        _row("p-ends-today", WORKSPACE_A, "active", effective_until=TODAY),
        _row("p-scheduled", WORKSPACE_A, "active", effective_from="2026-12-21"),
        _row("p-expired", WORKSPACE_A, "active", effective_until="2026-12-19"),
        _row("p-draft", WORKSPACE_A, "draft"),
        _row("p-pending", WORKSPACE_A, "pending"),
        _row("p-rejected", WORKSPACE_A, "rejected"),
        _row("p-inactive", WORKSPACE_A, "inactive"),
        _row("p-other-ws", WORKSPACE_B, "active"),
    ]
    repo = FakeRepo(rows)
    monkeypatch.setattr(policies_service, "repository", repo)
    monkeypatch.setattr(policies_service, "get_admin_client", object)
    monkeypatch.setattr(
        policies_service,
        "add_avatar_urls",
        lambda _admin, items, id_key, out_key: [{**item, out_key: None} for item in items],
    )

    page = policies_service.list_policy_page(
        object(), WORKSPACE_A, status="active", as_of=TODAY, limit=10, offset=0
    )

    assert repo.calls == [("list_policy_page", WORKSPACE_A, "active", TODAY, 10, 0)]
    assert page["total"] == 3
    assert [item["id"] for item in page["items"]] == [
        "p-unbounded",
        "p-starts-today",
        "p-ends-today",
    ]


def test_list_policy_page_uses_utc_today_when_as_of_omitted(monkeypatch):
    repo = FakeRepo([])
    monkeypatch.setattr(policies_service, "repository", repo)
    monkeypatch.setattr(policies_service, "get_admin_client", object)
    monkeypatch.setattr(policies_service, "_utc_today", lambda: TODAY)
    monkeypatch.setattr(policies_service, "add_avatar_urls", lambda *_args, **_kw: [])

    policies_service.list_policy_page(object(), WORKSPACE_A)

    assert repo.calls == [("list_policy_page", WORKSPACE_A, "active", TODAY, 50, 0)]


def test_repository_list_policy_page_applies_effective_date_filters():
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

        def or_(self, expr):
            calls.append(("or", expr))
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
        FakeClient(), WORKSPACE_A, status="active", as_of=TODAY, limit=10, offset=20
    )

    assert len(rows) == 1
    assert total == 1
    assert ("select", ("*",), {"count": "exact"}) in calls
    assert ("eq", "workspace_id", WORKSPACE_A) in calls
    assert ("eq", "status", "active") in calls
    assert ("or", f"effective_from.is.null,effective_from.lte.{TODAY}") in calls
    assert ("or", f"effective_until.is.null,effective_until.gte.{TODAY}") in calls
    assert ("order", "updated_at", True) in calls
    assert ("order", "id", False) in calls
    assert ("range", 20, 29) in calls


def test_repository_list_policy_page_handles_offset_past_end_with_empty_page():
    class FakeCountResponse:
        count = 3

    class FakeQuery:
        def __init__(self, is_count: bool) -> None:
            self.is_count = is_count

        def select(self, *_args, **kwargs):
            self.is_count = bool(kwargs.get("head"))
            return self

        def eq(self, *_args):
            return self

        def or_(self, *_args):
            return self

        def order(self, *_args, **_kwargs):
            return self

        def range(self, *_args):
            return self

        def execute(self):
            if self.is_count:
                return FakeCountResponse()
            raise APIError(
                {"message": "Requested range not satisfiable", "code": "PGRST103", "hint": None}
            )

    class FakeClient:
        def table(self, name):
            assert name == "policies"
            return FakeQuery(False)

    rows, total = policy_repository.list_policy_page(
        FakeClient(), WORKSPACE_A, status="active", as_of=TODAY, limit=10, offset=100
    )

    assert rows == []
    assert total == 3


def test_external_policies_route_requires_auth():
    client = TestClient(app)
    response = client.get(f"/api/v1/workspaces/{WORKSPACE_A}/policies")
    assert response.status_code == 401
    assert "detail" in response.json()


def test_external_policies_route_validates_query_params():
    app.dependency_overrides[external_routes.get_external_policies_reader] = lambda: (
        external_routes.PolicyReader(object(), WORKSPACE_A)
    )
    try:
        client = TestClient(app)
        base = f"/api/v1/workspaces/{WORKSPACE_A}/policies"
        assert client.get(base, params={"status": "enabled"}).status_code == 422
        assert client.get(base, params={"on": "not-a-date"}).status_code == 422
        assert client.get(base, params={"limit": 0}).status_code == 422
        assert client.get(base, params={"limit": 201}).status_code == 422
        assert client.get(base, params={"offset": -1}).status_code == 422
        assert client.get(base, params={"offset": 2**63}).status_code == 422
    finally:
        app.dependency_overrides.pop(external_routes.get_external_policies_reader, None)


def test_external_policies_route_defaults_status_to_active_and_filters_dates(monkeypatch):
    rows = [
        _row("p-active", WORKSPACE_A, "active"),
        _row("p-scheduled", WORKSPACE_A, "active", effective_from="2026-12-25"),
        _row("p-expired", WORKSPACE_A, "active", effective_until="2026-12-01"),
        _row("p-inactive", WORKSPACE_A, "inactive"),
        _row("p-draft", WORKSPACE_A, "draft"),
        _row("p-other", WORKSPACE_B, "active"),
    ]
    repo = FakeRepo(rows)
    monkeypatch.setattr(policies_service, "repository", repo)
    monkeypatch.setattr(policies_service, "get_admin_client", object)
    monkeypatch.setattr(
        policies_service,
        "add_avatar_urls",
        lambda _admin, items, id_key, out_key: [{**item, out_key: None} for item in items],
    )

    app.dependency_overrides[external_routes.get_external_policies_reader] = lambda: (
        external_routes.PolicyReader(object(), WORKSPACE_A)
    )
    try:
        client = TestClient(app)
        response = client.get(
            f"/api/v1/workspaces/{WORKSPACE_A}/policies",
            params={"on": TODAY, "limit": 25, "offset": 0},
        )
    finally:
        app.dependency_overrides.pop(external_routes.get_external_policies_reader, None)

    assert response.status_code == 200
    body = response.json()
    assert repo.calls == [("list_policy_page", WORKSPACE_A, "active", TODAY, 25, 0)]
    assert body["limit"] == 25
    assert body["offset"] == 0
    assert body["total"] == 1
    assert [item["id"] for item in body["items"]] == ["p-active"]


def test_external_policies_route_propagates_forbidden_for_non_member(monkeypatch):
    def deny(_client, _ws, _uid):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(external_routes, "require_reviewer_or_above", deny)
    stranger = make_user("stranger")
    monkeypatch.setattr(
        external_routes, "get_current_user", lambda request, authorization: stranger
    )
    client = TestClient(app)
    response = client.get(
        f"/api/v1/workspaces/{WORKSPACE_A}/policies", headers={"Authorization": "Bearer session"}
    )

    assert response.status_code == 403
    assert response.json() == {"detail": "You are not an active member of this workspace."}


def test_openapi_documents_external_route_separately_and_leaves_client_routes_untouched():
    schema = app.openapi()
    assert "/api/v1/policies/enabled" not in schema["paths"]

    operation = schema["paths"]["/api/v1/workspaces/{workspace_id}/policies"]["get"]
    assert operation["tags"] == ["external"]
    assert operation["summary"]
    assert "api keys coming" not in operation["description"].lower()
    assert "`policies:read`" in operation["description"]
    params_by_name = {p["name"]: p for p in operation["parameters"]}
    assert params_by_name["status"]["schema"]["default"] == "active"
    assert "on" in params_by_name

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
        "severity",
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


def test_existing_client_map_policy_response_is_pinned_and_lenient():
    mapped = policies_service._map_policy(
        _row(
            "p-1",
            description=None,
            labels=None,
            owner_id=None,
            created_by=None,
            version=0,
            status="legacy_status",
            created_at=None,
        )
    )
    assert tuple(mapped.keys()) == EXPECTED_CLIENT_POLICY_KEYS
    assert mapped["id"] == "p-1"
    assert mapped["workspaceId"] == WORKSPACE_A
    assert mapped["description"] == ""
    assert mapped["labels"] == []
    assert mapped["status"] == "legacy_status"
    assert mapped["ownerId"] == ""
    assert mapped["createdBy"] == ""
    assert mapped["createdAt"] is None
    assert mapped["version"] == 1
    assert "createdByAvatarUrl" not in mapped


def test_policy_editable_fields_is_shared_single_source_of_truth():
    editable = set(PolicyEditableFields.model_fields)
    assert editable <= set(PolicyInput.model_fields)
    assert editable <= set(PolicyResponse.model_fields)
    assert editable <= set(
        PolicyPageResponse.model_fields["items"].annotation.__args__[0].model_fields
    )
    # Labels sort the library; every other editable field, new ones too, needs approval again.
    assert set(policies_service.MATERIAL_FIELDS) == editable - {"labels"}
