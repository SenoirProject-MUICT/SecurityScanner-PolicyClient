"""Error handling (CORS on 500s, PostgREST error mapping) and input validation."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError
from pydantic import ValidationError

from policydesk_api.api.dependencies import get_current_user, require_platform_owner
from policydesk_api.api.v1.routes.auth import ProfileInput, SignUpInput
from policydesk_api.api.v1.routes.labels import LabelInput
from policydesk_api.main import app
from policydesk_api.schemas.api_key import ApiKeyInput
from policydesk_api.schemas.policy import ApprovalDecisionInput, PolicyInput
from policydesk_api.schemas.workspace import WorkspaceAction
from policydesk_api.services import labels as labels_service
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


def test_a_browser_on_another_origin_may_read_the_etag():
    response = TestClient(app).get("/openapi.json", headers={"Origin": ORIGIN})
    exposed = response.headers.get("access-control-expose-headers", "")
    assert {"ETag", "Retry-After"} <= {name.strip() for name in exposed.split(",")}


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


def test_update_and_delete_missing_label_returns_404(monkeypatch):
    monkeypatch.setattr(labels_service, "require_security_admin_or_owner", lambda *_args: None)
    monkeypatch.setattr(labels_service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        labels_service.repository, "rename_label_row", lambda *_args, **_values: None
    )
    monkeypatch.setattr(
        labels_service.repository, "delete_label_row", lambda *_args, **_values: None
    )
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
        "require_security_admin_or_owner",
        lambda *_args: (_ for _ in ()).throw(
            HTTPException(status_code=403, detail="Not a member.")
        ),
    )
    with pytest.raises(HTTPException) as exc:
        labels_service.create_label(make_user(), "00000000-0000-0000-0000-000000000001", "Security")
    assert exc.value.status_code == 403


def test_the_client_can_no_longer_write_activity_rows():
    """The server writes policy activity as part of each change; no route accepts client entries."""
    activity = app.openapi()["paths"]["/api/v1/policies/activity"]

    assert "get" in activity, "reading activity history must keep working"
    assert "post" not in activity, "clients must not be able to append history entries"


def test_review_request_non_uuid_returns_404():
    with pytest.raises(HTTPException) as exc:
        review_requests_service.get_review_request(
            make_user(),
            "00000000-0000-0000-0000-000000000001",
            "not-a-uuid",
        )
    assert exc.value.status_code == 404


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
        lambda _email: {
            "id": "user-2",
            "email": "dup@example.com",
            "email_confirmed_at": "2026-01-01T00:00:00Z",
        },
    )

    with pytest.raises(HTTPException) as exc:
        members_service._invite(
            admin, "00000000-0000-0000-0000-000000000001", make_user(), "dup@example.com"
        )
    assert exc.value.status_code == 409


@pytest.mark.parametrize("surrogate", [r"\ud83d", r"\ude00", r"\ude00\ud83d"])
@pytest.mark.parametrize(
    ("method", "path", "payload_template"),
    [
        (
            "POST",
            "/api/v1/auth/sign-up",
            '{{"email":"a@example.com","password":"ValidPass123","name":"Alex {s}"}}',
        ),
        ("PATCH", "/api/v1/auth/me", '{{"name":"Alex {s}"}}'),
        (
            "POST",
            "/api/v1/workspace-members",
            '{{"action":"create-workspace","name":"Team {s}"}}',
        ),
        (
            "POST",
            "/api/v1/labels?workspace_id=00000000-0000-0000-0000-000000000001",
            '{{"name":"Bug {s}"}}',
        ),
        (
            "POST",
            "/api/v1/labels?workspace_id=00000000-0000-0000-0000-000000000001",
            '{{"name":"Bug","description":"desc {s}"}}',
        ),
        (
            "POST",
            "/api/v1/policies?workspace_id=00000000-0000-0000-0000-000000000001",
            '{{"name":"Policy {s}","status":"draft"}}',
        ),
        (
            "POST",
            "/api/v1/api-keys?workspace_id=00000000-0000-0000-0000-000000000001",
            '{{"name":"Key {s}"}}',
        ),
    ],
)
def test_broken_emoji_surrogates_return_422_not_500(method, path, payload_template, surrogate):
    user = make_user()
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        client = TestClient(app, raise_server_exceptions=False)
        response = client.request(
            method,
            path,
            content=payload_template.format(s=surrogate).encode("utf-8"),
            headers={"Content-Type": "application/json", "Origin": ORIGIN},
        )
        assert response.status_code == 422, response.text
        assert response.headers.get("access-control-allow-origin") == ORIGIN
        assert response.headers.get("x-request-id")
        detail = response.json()["detail"]
        assert isinstance(detail, list)
        assert any(
            "Input contains an unsupported character." in item.get("msg", "") for item in detail
        )
    finally:
        app.dependency_overrides.pop(get_current_user, None)


def test_platform_rate_limits_rejects_surrogate_key_and_note_without_echoing_input():
    user = make_user()
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[require_platform_owner] = lambda: user
    try:
        client = TestClient(app, raise_server_exceptions=False)
        for body in (
            b'{"values":{"bad\\ud83d":5},"version":1}',
            b'{"values":{"bad\\ud83d":5},"version":1,"note":"oops\\ude00"}',
        ):
            response = client.put(
                "/api/v1/platform/rate-limits",
                content=body,
                headers={"Content-Type": "application/json", "Origin": ORIGIN},
            )
            assert response.status_code == 422, response.text
            assert response.headers.get("access-control-allow-origin") == ORIGIN
            assert response.headers.get("x-request-id")
            detail = response.json()["detail"]
            assert isinstance(detail, list)
            assert all("input" not in item for item in detail)
            assert any(
                "Input contains an unsupported character." in item.get("msg", "") for item in detail
            )
    finally:
        app.dependency_overrides.pop(require_platform_owner, None)
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("emoji", ["😀", r"\ud83d\ude00"])
def test_valid_emojis_are_still_accepted(emoji):
    assert ProfileInput.model_validate_json(f'{{"name":"Alex {emoji}"}}').name.startswith("Alex ")
    assert SignUpInput.model_validate_json(
        f'{{"email":"a@example.com","password":"ValidPass123","name":"Alex {emoji}"}}'
    ).name.startswith("Alex ")
    assert WorkspaceAction.model_validate_json(
        f'{{"action":"create-workspace","name":"Team {emoji}"}}'
    ).name
    assert LabelInput.model_validate_json(f'{{"name":"Bug {emoji}"}}').name
    assert PolicyInput.model_validate_json(f'{{"name":"Policy {emoji}","status":"draft"}}').name
    assert ApiKeyInput.model_validate_json(f'{{"name":"Key {emoji}"}}').name
