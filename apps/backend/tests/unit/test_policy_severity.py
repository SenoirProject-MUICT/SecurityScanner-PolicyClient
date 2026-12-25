"""Policy severity: values, defaults, material-edit rules, filters and mappings.

Severity says how serious it is if a policy is broken: `low`, `medium` or `high`, lowercase in
the API and the database, never null. Existing and omitted values read as `medium`. Changing it
is a material edit like changing the policy text: same permissions, version bump, and review.
"""

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import external_policies as external_routes
from policydesk_api.main import app
from policydesk_api.repositories import policies as policy_repo
from policydesk_api.schemas.policy import PolicyInput, PolicyUpdateInput
from policydesk_api.services import policies
from tests.unit.conftest import make_user

WORKSPACE = "workspace-1"
SEVERITY_VALUES = ("low", "medium", "high")


# ---- schema -------------------------------------------------------------------------------------


def test_a_new_policy_defaults_to_medium_severity():
    policy = PolicyInput(name="MFA")

    assert policy.severity == "medium"


def test_an_update_that_omits_severity_leaves_it_unset_for_the_service():
    """The update model cannot carry the default: the service must inherit the stored value."""
    payload = PolicyUpdateInput(name="MFA", expected_version=1)

    assert "severity" not in payload.model_fields_set
    assert payload.severity is None


@pytest.mark.parametrize("severity", SEVERITY_VALUES)
def test_each_severity_value_is_accepted_lowercase(severity):
    assert PolicyInput(name="MFA", severity=severity).severity == severity


@pytest.mark.parametrize(
    "severity",
    ["HIGH", "Low", "critical", "", "medium ", None, "medium\0"],
)
def test_anything_else_is_a_422(severity):
    with pytest.raises(ValidationError):
        PolicyInput(name="MFA", severity=severity)


def test_an_explicit_null_severity_on_update_is_refused():
    """Omitted means unchanged; `null` is not a value, so it is a 422."""
    with pytest.raises(ValidationError):
        PolicyUpdateInput.model_validate({"name": "MFA", "expectedVersion": 1, "severity": None})


def test_the_api_speaks_camel_case_for_severity():
    assert PolicyInput.model_validate({"name": "MFA", "severity": "high"}).severity == "high"


# ---- create and update rules --------------------------------------------------------------------


class FakePolicyRepository:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.events: list[dict] = []
        self.review = False
        self.admins = 1

    def add(self, **overrides) -> dict:
        row = {
            "id": f"policy-{len(self.rows) + 1}",
            "workspace_id": WORKSPACE,
            "name": "Passwords",
            "description": "Rotate",
            "labels": ["a"],
            "status": "draft",
            "severity": "medium",
            "effective_from": None,
            "effective_until": None,
            "version": 1,
            "owner_id": "user-1",
            "created_by": "Ada",
            "submitted_by": None,
            "submitted_at": None,
            "created_at": "2026-01-01T00:00:00+00:00",
            "updated_at": "2026-01-01T00:00:00+00:00",
        }
        row.update(overrides)
        self.rows[row["id"]] = row
        return row

    def get_review_enabled(self, client, workspace_id):
        return self.review

    def get_policy_row(self, client, policy_id, workspace_id):
        row = self.rows.get(policy_id)
        return dict(row) if row and row["workspace_id"] == workspace_id else None

    def create_policy_row(self, client, values, required_labels=()):
        return dict(self.add(**values))

    def transition_policy_row(
        self,
        client,
        policy_id,
        workspace_id,
        from_statuses,
        version,
        values,
        *,
        actor_id=None,
        actor_name=None,
        expected_labels=None,
        required_labels=(),
    ):
        row = self.rows[policy_id]
        if row["status"] not in from_statuses or row["version"] != version:
            return None
        row.update(values)
        return dict(row)

    def create_approval_event_row(self, admin, values):
        self.events.append(values)

    def create_activity_row(
        self, client, workspace_id, owner_id, policy_id, policy_name, activity_type
    ):
        return None

    def list_policy_version_rows(self, client, workspace_id, policy_id):
        row = self.rows[policy_id]
        return [dict(row, id="version-1", policy_id=policy_id)]

    def count_active_writers(self, admin, workspace_id):
        return self.admins


@pytest.fixture
def repo(monkeypatch):
    fake = FakePolicyRepository()
    monkeypatch.setattr(policies, "repository", fake)
    monkeypatch.setattr(policies, "get_admin_client", object)
    monkeypatch.setattr(policies, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *args: None)
    return fake


def create_payload(**overrides) -> PolicyInput:
    values = {"name": "Passwords", "status": "active"}
    values.update(overrides)
    return PolicyInput(**values)


def update_payload(expected_version: int = 1, **overrides) -> PolicyUpdateInput:
    values = {
        "name": "Passwords",
        "description": "Rotate",
        "labels": ["a"],
        "status": "active",
        "expected_version": expected_version,
    }
    values.update(overrides)
    return PolicyUpdateInput(**values)


def test_creating_a_policy_without_severity_stores_medium(repo):
    policy = policies.create_policy(make_user(), WORKSPACE, create_payload())

    assert policy["severity"] == "medium"
    assert repo.rows["policy-1"]["severity"] == "medium"


@pytest.mark.parametrize("severity", SEVERITY_VALUES)
def test_creating_a_policy_with_each_severity_stores_it(repo, severity):
    policy = policies.create_policy(make_user(), WORKSPACE, create_payload(severity=severity))

    assert policy["severity"] == severity


def test_updating_a_policy_without_severity_keeps_the_stored_one_without_a_version_bump(repo):
    row = repo.add(status="active", severity="high")

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(description="Rotate quarterly")
    )

    assert policy["severity"] == "high"
    assert repo.rows[row["id"]]["severity"] == "high"
    # The text edit is material; the inherited severity is not an extra change.
    assert policy["version"] == 2


@pytest.mark.parametrize("severity", ["low", "high"])
def test_changing_severity_is_a_material_edit_that_bumps_the_version(repo, severity):
    repo.review = True
    row = repo.add(status="active", severity="medium")

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(severity=severity)
    )

    assert policy["severity"] == severity
    assert policy["version"] == 2
    assert policy["status"] == "pending"
    assert [event["action"] for event in repo.events] == ["reopened", "submitted"]


def test_a_severity_edit_on_an_approved_policy_reopens_review(repo):
    repo.review = True
    row = repo.add(status="active", severity="medium")

    policies.update_policy(make_user(), WORKSPACE, row["id"], update_payload(severity="high"))

    assert [event["action"] for event in repo.events] == ["reopened", "submitted"]


def test_an_approved_policy_stays_approved_when_only_the_status_is_resaved(repo):
    """Resaving an approved policy without any change (severity included) keeps the approval."""
    repo.review = True
    row = repo.add(status="active", severity="high")

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(severity="high")
    )

    assert (policy["status"], policy["version"]) == ("active", 1)
    assert repo.events == []


def test_updating_a_policy_from_medium_to_low_passes_severity_to_the_rpc(repo):
    row = repo.add(status="active", severity="medium")
    calls: list[dict] = []
    original = repo.transition_policy_row

    def spy(client, policy_id, workspace_id, from_statuses, version, values, **kwargs):
        calls.append(dict(values))
        return original(client, policy_id, workspace_id, from_statuses, version, values, **kwargs)

    repo.transition_policy_row = spy
    policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(severity="low", description="New")
    )

    assert calls[0]["severity"] == "low"


# ---- repository RPC and columns ------------------------------------------------------------------


def test_transition_policy_row_sends_severity_to_the_rpc():
    admin = MagicMock()
    admin.rpc.return_value.execute.return_value = SimpleNamespace(
        data=[{"id": "policy-1", "version": 2}]
    )

    policy_repo.transition_policy_row(
        admin,
        "policy-1",
        WORKSPACE,
        ["active"],
        1,
        {
            "name": "Passwords v2",
            "description": "Updated",
            "labels": ["a"],
            "severity": "high",
            "status": "pending",
            "version": 2,
        },
    )

    _, params = admin.rpc.call_args.args
    assert params["p_severity"] == "high"


def test_the_rpc_keeps_the_stored_severity_when_a_caller_omits_it():
    admin = MagicMock()
    admin.rpc.return_value.execute.return_value = SimpleNamespace(data=[])

    policy_repo.transition_policy_row(
        admin,
        "policy-1",
        WORKSPACE,
        ["active"],
        1,
        {"name": "Passwords v2", "status": "pending", "version": 2},
    )

    _, params = admin.rpc.call_args.args
    assert params["p_severity"] is None


def test_scanner_columns_include_severity():
    assert "severity" in policy_repo.SCANNER_COLUMNS.split(",")


# ---- mappings ------------------------------------------------------------------------------------


def stored_row(**overrides) -> dict:
    row = {
        "id": "p-1",
        "workspace_id": WORKSPACE,
        "policy_id": "p-1",
        "version": 1,
        "name": "N",
        "status": "active",
        "created_at": "2026-01-01T00:00:00+00:00",
        "updated_at": "2026-01-01T00:00:00+00:00",
    }
    return {**row, **overrides}


def test_map_policy_returns_severity_and_reads_old_rows_as_medium():
    assert policies._map_policy(stored_row())["severity"] == "medium"
    assert policies._map_policy(stored_row(severity="low"))["severity"] == "low"


def test_map_policy_version_returns_severity_and_reads_old_versions_as_medium():
    assert policies._map_policy_version(stored_row())["severity"] == "medium"
    assert policies._map_policy_version(stored_row(severity="high"))["severity"] == "high"


# ---- version read endpoints ---------------------------------------------------------------------


def test_version_routes_return_severity(repo):
    row = repo.add(version=2, status="active", severity="high")
    user = make_user("user-3", "Reviewer")
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        client = TestClient(app)
        response = client.get(f"/api/v1/policies/{row['id']}/versions?workspace_id={WORKSPACE}")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json()[0]["severity"] == "high"


# ---- external list filter -----------------------------------------------------------------------


def test_the_repository_applies_the_severity_filter():
    admin = MagicMock()
    admin.table.return_value.select.return_value.count = "exact"
    admin.table.return_value.order.return_value.range.return_value.execute.return_value = (
        SimpleNamespace(data=[], count=0)
    )
    # Postgrest query builder chains return the builder itself in production; emulate that.
    builder = admin.table.return_value
    builder.select.return_value = builder
    builder.eq.return_value = builder
    builder.or_.return_value = builder
    builder.order.return_value = builder
    builder.range.return_value = builder

    policy_repo.list_policy_page(admin, WORKSPACE, status="active", severity="high")

    filter_calls = [call for call in builder.eq.call_args_list]
    assert ("severity", "high") in [call.args for call in filter_calls]
    assert ("workspace_id", WORKSPACE) in [call.args for call in filter_calls]


def test_the_severity_filter_is_omitted_when_not_asked_for():
    admin = MagicMock()
    builder = admin.table.return_value
    builder.select.return_value = builder
    builder.eq.return_value = builder
    builder.or_.return_value = builder
    builder.order.return_value = builder
    builder.range.return_value = builder
    builder.range.return_value.execute.return_value = SimpleNamespace(data=[], count=0)

    policy_repo.list_policy_page(admin, WORKSPACE, status="active")

    assert ("severity", "medium") not in [call.args for call in builder.eq.call_args_list]


def test_the_external_route_accepts_a_severity_filter_and_validates_the_value(monkeypatch):
    calls: list[dict] = []

    class FakeRepo:
        def list_policy_page(self, client, workspace_id, **kwargs):
            calls.append(kwargs)
            return [], 0

    monkeypatch.setattr(policies, "repository", FakeRepo())
    monkeypatch.setattr(external_routes, "get_admin_client", object)
    monkeypatch.setattr(external_routes, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(external_routes, "get_current_user", lambda *_args: make_user())
    monkeypatch.setattr(policies, "add_avatar_urls", lambda _admin, items, **_kwargs: items)
    monkeypatch.setattr(policies, "get_admin_client", object)
    client = TestClient(app)
    headers = {"Authorization": "Bearer session-token"}
    url = "/api/v1/workspaces/ws/policies"
    ok = client.get(url, params={"severity": "low", "status": "active"}, headers=headers)
    bad = client.get(url, params={"severity": "critical"}, headers=headers)

    assert ok.status_code == 200
    assert bad.status_code == 422
    assert calls[0]["severity"] == "low"


# ---- scanner ------------------------------------------------------------------------------------


def test_the_scanner_maps_severity_and_includes_it_in_the_hash():
    from policydesk_api.services import scanner_policies as scanner_service

    rows = [
        {
            "id": "p-1",
            "workspace_id": WORKSPACE,
            "name": "N",
            "description": "D",
            "labels": [],
            "status": "active",
            "version": 1,
            "updated_at": "2026-01-01T00:00:00+00:00",
            "severity": "high",
        },
    ]
    policy_set = scanner_service.PolicySet(
        WORKSPACE, "2026-12-20", [scanner_service._map(rows[0], "2026-12-20")], "x"
    )

    assert policy_set.policies[0]["severity"] == "high"
    # The hash is computed over the mapped payload, so severity is part of the content.
    body = scanner_service.render_body(
        scanner_service.PolicySet(
            WORKSPACE,
            "2026-12-20",
            policy_set.policies,
            scanner_service._digest("2026-12-20", policy_set.policies),
        )
    )
    assert b'"severity":"high"' in body


def test_changing_only_severity_changes_the_scanner_hash():
    from policydesk_api.services import scanner_policies as scanner_service

    def digest(severity: str) -> str:
        row = stored_row(labels=[], severity=severity)
        return scanner_service._digest("2026-12-20", [scanner_service._map(row, "2026-12-20")])

    assert digest("low") != digest("high")


def test_the_scanner_reads_old_rows_as_medium():
    from policydesk_api.services import scanner_policies as scanner_service

    row = {
        "id": "p-1",
        "workspace_id": WORKSPACE,
        "name": "N",
        "description": "D",
        "labels": [],
        "status": "active",
        "version": 1,
        "updated_at": "2026-01-01T00:00:00+00:00",
    }
    assert scanner_service._map(row, "2026-12-20")["severity"] == "medium"


# ---- OpenAPI ------------------------------------------------------------------------------------


def test_openapi_documents_severity_on_the_policy_schemas():
    schema = app.openapi()
    policy_props = schema["components"]["schemas"]["PolicyResponse"]["properties"]
    version_props = schema["components"]["schemas"]["PolicyVersionResponse"]["properties"]
    scanner_props = schema["components"]["schemas"]["ScannerPolicy"]["properties"]

    assert policy_props["severity"]["enum"] == list(SEVERITY_VALUES)
    assert version_props["severity"]["enum"] == list(SEVERITY_VALUES)
    assert scanner_props["severity"]["enum"] == list(SEVERITY_VALUES)
    for props in (policy_props, version_props, scanner_props):
        assert props["severity"].get("description")


def test_openapi_publishes_severity_on_update_as_optional_and_not_nullable():
    """A schema-valid request must not be refused: `null` is a 422, so it is not published."""
    schema = app.openapi()
    body = schema["paths"]["/api/v1/policies/{policy_id}"]["put"]["requestBody"]
    name = body["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
    update = schema["components"]["schemas"][name]
    severity = update["properties"]["severity"]

    assert severity["type"] == "string"
    assert severity["enum"] == list(SEVERITY_VALUES)
    assert "anyOf" not in severity
    assert "default" not in severity
    assert "severity" not in update.get("required", [])


def test_openapi_documents_the_severity_query_parameter():
    schema = app.openapi()
    operation = schema["paths"]["/api/v1/workspaces/{workspace_id}/policies"]["get"]
    params = {p["name"]: p for p in operation["parameters"]}

    assert params["severity"]["required"] is False
    assert params["severity"]["schema"]["anyOf"][0]["enum"] == list(SEVERITY_VALUES)


# ---- migration contract -------------------------------------------------------------------------


def test_the_severity_migration_columns_and_rules():
    sql = (
        Path(__file__).parents[2] / "supabase" / "migrations" / "20261222010000_policy_severity.sql"
    ).read_text()

    # Columns: NOT NULL, default medium, CHECK on both tables.
    assert "alter table public.policies add column if not exists severity" in sql
    assert "alter table public.policy_versions add column if not exists severity" in sql
    assert sql.count("default 'medium'") >= 2
    assert sql.count("'low', 'medium', 'high'") >= 2
    # Severity is a material column in the version bump trigger.
    assert "new.severity is distinct from old.severity" in sql
    # Snapshots record severity on create and on a version bump.
    assert sql.count("new.severity") >= 3
    # The versioned update RPC takes and sets severity.
    assert "p_severity text" in sql
    assert "severity = coalesce(p_severity, severity)" in sql
    # The old RPC signature is replaced, not left beside the new one.
    assert "drop function" in sql.lower()
