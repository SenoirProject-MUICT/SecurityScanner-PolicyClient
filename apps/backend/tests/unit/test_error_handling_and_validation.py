"""Error handling (CORS on 500s, PostgREST error mapping) and input validation."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError
from pydantic import ValidationError

from policydesk_api.api.v1.routes.labels import LabelInput
from policydesk_api.main import app
from policydesk_api.schemas.policy import ActivityInput, ApprovalDecisionInput, PolicyInput
from policydesk_api.schemas.workspace import WorkspaceAction
from policydesk_api.services import labels as labels_service
from policydesk_api.services import policies as policies_service
from policydesk_api.services import review_requests as review_requests_service
from policydesk_api.services import workspace_members as members_service
from tests.unit.conftest import make_user

ORIGIN = "http://localhost:5173"


def _api_error(code: str, message: str = "db error") -> APIError:
    return APIError({"code": code, "message": message, "details": None, "hint": None})


def test_unhandled_500_preserves_cors_headers():
    @app.get("/_test/boom")
    def _boom():
        raise RuntimeError("unexpected boom")

    try:
        client = TestClient(app, raise_server_exceptions=False)
        response = client.get("/_test/boom", headers={"Origin": ORIGIN})
        assert response.status_code == 500
        assert response.headers.get("access-control-allow-origin") == ORIGIN
        assert response.headers.get("x-request-id")
        assert response.json()["detail"] == "Internal server error."
    finally:
        app.router.routes[:] = [
            r for r in app.router.routes if getattr(r, "path", None) != "/_test/boom"
        ]


@pytest.mark.parametrize(
    ("code", "expected_status"),
    [
        ("22P02", 400),
        ("22P05", 422),
        ("22007", 422),
        ("22008", 422),
        ("23514", 422),
        ("23505", 409),
        ("42501", 403),
        ("PGRST116", 404),
    ],
)
def test_postgrest_api_errors_map_to_4xx_with_cors(code: str, expected_status: int):
    path = f"/_test/pg-{code}"

    @app.get(path)
    def _raise_pg():
        raise _api_error(code)

    try:
        client = TestClient(app, raise_server_exceptions=False)
        response = client.get(path, headers={"Origin": ORIGIN})
        assert response.status_code == expected_status
        assert response.headers.get("access-control-allow-origin") == ORIGIN
        assert response.json().get("detail")
    finally:
        app.router.routes[:] = [r for r in app.router.routes if getattr(r, "path", None) != path]


@pytest.mark.parametrize(
    "values",
    [
        {"name": "Valid", "effectiveFrom": ""},
        {"name": "Valid", "effectiveUntil": ""},
        {"name": "Valid", "effectiveFrom": "0000-01-01"},
        {"name": "Valid", "effectiveFrom": "next week"},
        {"name": "Valid", "effectiveFrom": "tomorrow"},
        {"name": "Valid", "effectiveFrom": "infinity"},
        {"name": "Valid", "effectiveFrom": "2026-02-01", "effectiveUntil": "2026-01-01"},
        {"name": "Bad\x00name"},
        {"name": "Valid", "description": "Has\x00nul"},
        {"name": "Valid", "labels": ["ok", "bad\x00label"]},
    ],
)
def test_policy_input_rejects_bad_dates_and_nul_bytes(values):
    with pytest.raises(ValidationError):
        PolicyInput.model_validate(values)


def test_other_schemas_reject_nul_bytes():
    with pytest.raises(ValidationError):
        WorkspaceAction.model_validate({"action": "create-workspace", "name": "Bad\x00Space"})
    with pytest.raises(ValidationError):
        LabelInput(name="Bad\x00Label")
    with pytest.raises(ValidationError):
        ApprovalDecisionInput(note="Bad\x00Note")
    with pytest.raises(ValidationError):
        ActivityInput.model_validate(
            {
                "policyId": "00000000-0000-0000-0000-000000000001",
                "policyName": "Bad\x00Policy",
                "activityType": "added",
            }
        )


def test_update_and_delete_missing_label_returns_404(monkeypatch):
    monkeypatch.setattr(
        labels_service, "require_member", lambda *_args: {"role": "member", "status": "active"}
    )
    monkeypatch.setattr(labels_service, "get_admin_client", lambda: object())
    monkeypatch.setattr(labels_service.repository, "rename_label_row", lambda *_args: None)
    monkeypatch.setattr(labels_service.repository, "get_label_row", lambda *_args: None)
    user = make_user()

    with pytest.raises(HTTPException) as update_exc:
        labels_service.update_label(
            user,
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
            "Renamed",
        )
    assert update_exc.value.status_code == 404

    with pytest.raises(HTTPException) as delete_exc:
        labels_service.delete_label(
            user, "00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002"
        )
    assert delete_exc.value.status_code == 404


def test_non_member_create_label_returns_403(monkeypatch):
    monkeypatch.setattr(
        labels_service,
        "require_member",
        lambda *_args: (_ for _ in ()).throw(
            HTTPException(status_code=403, detail="Not a member.")
        ),
    )
    with pytest.raises(HTTPException) as exc:
        labels_service.create_label(make_user(), "00000000-0000-0000-0000-000000000001", "Security")
    assert exc.value.status_code == 403


def test_activity_rejects_non_member_and_non_uuid_policy_id(monkeypatch):
    monkeypatch.setattr(
        policies_service,
        "require_member",
        lambda *_args: (_ for _ in ()).throw(
            HTTPException(status_code=403, detail="Not a member.")
        ),
    )
    with pytest.raises(HTTPException) as member_exc:
        policies_service.record_policy_activity(
            make_user(),
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
            "Policy",
            "added",
        )
    assert member_exc.value.status_code == 403

    monkeypatch.setattr(
        policies_service, "require_member", lambda *_args: {"role": "member", "status": "active"}
    )
    with pytest.raises(HTTPException) as uuid_exc:
        policies_service.record_policy_activity(
            make_user(),
            "00000000-0000-0000-0000-000000000001",
            "abc",
            "Policy",
            "added",
        )
    assert uuid_exc.value.status_code == 422


def test_review_request_non_uuid_returns_404():
    with pytest.raises(HTTPException) as exc:
        review_requests_service.get_review_request(
            make_user(),
            "00000000-0000-0000-0000-000000000001",
            "not-a-uuid",
        )
    assert exc.value.status_code == 404


@pytest.mark.parametrize(
    ("upstream_status", "expected_status"),
    [
        (400, 422),
        (422, 422),
        (429, 429),
        (401, 502),
        (403, 502),
        (500, 502),
    ],
)
def test_send_invite_upstream_status_mapping(monkeypatch, upstream_status, expected_status):
    request = httpx.Request("POST", "http://supabase.test/auth/v1/invite")
    response = httpx.Response(upstream_status, request=request, json={"msg": "upstream error"})
    monkeypatch.setattr(members_service.httpx, "post", lambda *_args, **_kwargs: response)

    with pytest.raises(HTTPException) as exc:
        members_service._send_invite("newbie@example.com")
    assert exc.value.status_code == expected_status


def test_concurrent_duplicate_invite_returns_409(monkeypatch):
    select_chain = MagicMock()
    select_chain.select.return_value = select_chain
    select_chain.eq.return_value = select_chain
    select_chain.limit.return_value = select_chain
    select_chain.execute.return_value = SimpleNamespace(data=[])

    insert_chain = MagicMock()
    insert_chain.select.return_value = insert_chain
    insert_chain.single.return_value = insert_chain
    insert_chain.execute.side_effect = _api_error("23505", "duplicate key value")

    table_mock = MagicMock()
    table_mock.select.side_effect = select_chain.select
    table_mock.insert.return_value = insert_chain

    admin = MagicMock()
    admin.table.return_value = table_mock

    monkeypatch.setattr(
        members_service,
        "_find_auth_user",
        lambda _email: {"id": "user-2", "email": "dup@example.com"},
    )

    with pytest.raises(HTTPException) as exc:
        members_service._invite(
            admin, "00000000-0000-0000-0000-000000000001", make_user(), "dup@example.com", "member"
        )
    assert exc.value.status_code == 409
