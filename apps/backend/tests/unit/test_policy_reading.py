"""Unit tests for policy read confirmations (KAN-79): contract, validation, permissions, privacy."""

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.schemas.policy_reading import (
    PolicyReadConfirmationSettingInput,
    PolicyReadConfirmInput,
)
from policydesk_api.services import policy_reading as service

WS_ID = str(uuid4())
OTHER_WS_ID = str(uuid4())
POLICY_ID = str(uuid4())
USER_ID = str(uuid4())
ADMIN_ID = str(uuid4())


def _user(user_id: str = USER_ID, name: str = "Ada"):
    return SimpleNamespace(id=user_id, name=name, supabase=MagicMock())


def _policy_row(**overrides) -> dict:
    base = {
        "id": POLICY_ID,
        "workspace_id": WS_ID,
        "name": "Using AI tools at work",
        "description": "Ask before pasting customer data.",
        "status": "active",
        "read_confirmation_required": True,
        "read_confirmation_version": 2,
    }
    base.update(overrides)
    return base


class TestSchemas:
    def test_confirm_input_rejects_extra_fields_like_user_id(self):
        with pytest.raises(ValueError):
            PolicyReadConfirmInput.model_validate({"expectedVersion": 2, "userId": str(uuid4())})

    def test_confirm_input_accepts_camel_and_snake_and_checks_bounds(self):
        assert PolicyReadConfirmInput.model_validate({"expectedVersion": 3}).expected_version == 3
        assert PolicyReadConfirmInput.model_validate({"expected_version": 1}).expected_version == 1
        for bad in (0, -1, 2_147_483_648):
            with pytest.raises(ValueError):
                PolicyReadConfirmInput.model_validate({"expectedVersion": bad})

    def test_setting_input_forbids_extra_fields(self):
        assert PolicyReadConfirmationSettingInput.model_validate({"required": True}).required
        with pytest.raises(ValueError):
            PolicyReadConfirmationSettingInput.model_validate({"required": True, "version": 5})


class TestAttachMyReadConfirmations:
    def test_empty_policy_list_skips_database_lookup(self, monkeypatch):
        called = False

        def boom(*_args, **_kwargs):
            nonlocal called
            called = True
            return []

        monkeypatch.setattr(service.reading_repo, "list_my_confirmation_rows", boom)
        assert service.attach_my_read_confirmations(MagicMock(), WS_ID, USER_ID, [], []) == []
        assert not called

    def test_computes_needs_read_confirmation_for_active_required_policies(self, monkeypatch):
        rows = [
            _policy_row(
                id="p-need",
                status="active",
                read_confirmation_required=True,
                read_confirmation_version=2,
            ),
            _policy_row(
                id="p-done",
                status="active",
                read_confirmation_required=True,
                read_confirmation_version=2,
            ),
            _policy_row(
                id="p-old",
                status="active",
                read_confirmation_required=True,
                read_confirmation_version=3,
            ),
            _policy_row(
                id="p-off",
                status="inactive",
                read_confirmation_required=True,
                read_confirmation_version=1,
            ),
            _policy_row(
                id="p-draft",
                status="draft",
                read_confirmation_required=True,
                read_confirmation_version=1,
            ),
            _policy_row(
                id="p-not-req",
                status="active",
                read_confirmation_required=False,
                read_confirmation_version=1,
            ),
        ]
        policies = [{"id": r["id"], "status": r["status"], "ownerId": USER_ID} for r in rows]
        monkeypatch.setattr(
            service.reading_repo,
            "list_my_confirmation_rows",
            lambda *_args: [
                {
                    "policy_id": "p-done",
                    "policy_version": 2,
                    "confirmed_at": "2026-12-27T10:00:00Z",
                },
                {"policy_id": "p-old", "policy_version": 1, "confirmed_at": "2026-12-20T10:00:00Z"},
                {"policy_id": "p-old", "policy_version": 2, "confirmed_at": "2026-12-22T10:00:00Z"},
                {
                    "policy_id": "p-not-req",
                    "policy_version": 1,
                    "confirmed_at": "2026-12-19T10:00:00Z",
                },
            ],
        )

        enriched = {
            p["id"]: p
            for p in service.attach_my_read_confirmations(
                MagicMock(), WS_ID, USER_ID, policies, rows
            )
        }

        # Author is NOT exempt when confirmation is required and policy is active.
        assert enriched["p-need"]["readConfirmationRequired"] is True
        assert enriched["p-need"]["readConfirmationVersion"] == 2
        assert enriched["p-need"]["readConfirmedVersion"] is None
        assert enriched["p-need"]["readConfirmedAt"] is None
        assert enriched["p-need"]["needsReadConfirmation"] is True

        assert enriched["p-done"]["readConfirmedVersion"] == 2
        assert enriched["p-done"]["readConfirmedAt"] == "2026-12-27T10:00:00Z"
        assert enriched["p-done"]["needsReadConfirmation"] is False

        assert enriched["p-old"]["readConfirmedVersion"] == 2
        assert enriched["p-old"]["readConfirmedAt"] == "2026-12-22T10:00:00Z"
        assert enriched["p-old"]["needsReadConfirmation"] is True

        assert enriched["p-off"]["needsReadConfirmation"] is False
        assert enriched["p-draft"]["needsReadConfirmation"] is False
        assert enriched["p-not-req"]["needsReadConfirmation"] is False
        assert enriched["p-not-req"]["readConfirmedVersion"] == 1


class TestConfirmPolicyRead:
    def test_passes_caller_user_id_never_payload_and_maps_success(self, monkeypatch):
        monkeypatch.setattr(service, "require_reviewer_or_above", MagicMock())
        admin = MagicMock()
        monkeypatch.setattr(service, "get_admin_client", lambda: admin)
        captured: dict = {}

        def fake_rpc(_client, workspace_id, policy_id, user_id, expected_version):
            captured.update(
                workspace_id=workspace_id,
                policy_id=policy_id,
                user_id=user_id,
                expected_version=expected_version,
            )
            return {
                "result": "confirmed",
                "policy_version": 2,
                "confirmed_at": "2026-12-27T12:00:00+00:00",
            }

        monkeypatch.setattr(service.reading_repo, "confirm_policy_read", fake_rpc)

        result = service.confirm_policy_read(_user(USER_ID), WS_ID, POLICY_ID, 2)

        assert captured == {
            "workspace_id": WS_ID,
            "policy_id": POLICY_ID,
            "user_id": USER_ID,
            "expected_version": 2,
        }
        assert result == {
            "policyId": POLICY_ID,
            "workspaceId": WS_ID,
            "policyVersion": 2,
            "confirmedAt": "2026-12-27T12:00:00+00:00",
            "alreadyConfirmed": False,
        }

    def test_already_confirmed_returns_200_shape_with_flag(self, monkeypatch):
        monkeypatch.setattr(service, "require_reviewer_or_above", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "confirm_policy_read",
            lambda *_: {
                "result": "already_confirmed",
                "policy_version": 2,
                "confirmed_at": "2026-12-27T11:00:00+00:00",
            },
        )
        result = service.confirm_policy_read(_user(), WS_ID, POLICY_ID, 2)
        assert result["alreadyConfirmed"] is True
        assert result["confirmedAt"] == "2026-12-27T11:00:00+00:00"

    @pytest.mark.parametrize(
        ("rpc_result", "status_code", "reason"),
        [
            ({"result": "not_found"}, 404, None),
            ({"result": "not_a_member"}, 403, None),
            ({"result": "not_required"}, 409, "not_required"),
            ({"result": "not_active"}, 409, "not_active"),
            ({"result": "version_conflict", "current_version": 4}, 409, "version_changed"),
            ({"result": "invalid_version"}, 422, None),
        ],
    )
    def test_maps_rpc_refusals(self, monkeypatch, rpc_result, status_code, reason):
        monkeypatch.setattr(service, "require_reviewer_or_above", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(service.reading_repo, "confirm_policy_read", lambda *_: rpc_result)

        with pytest.raises(HTTPException) as exc:
            service.confirm_policy_read(_user(), WS_ID, POLICY_ID, 2)

        assert exc.value.status_code == status_code
        if reason is not None:
            assert exc.value.detail["reason"] == reason
        if rpc_result["result"] == "version_conflict":
            assert exc.value.detail["currentVersion"] == 4


class TestSetRequired:
    def test_skips_write_when_value_is_unchanged(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(
            service.policy_repo,
            "get_policy_row",
            lambda *_: _policy_row(read_confirmation_required=True),
        )
        update = MagicMock()
        monkeypatch.setattr(service.reading_repo, "set_read_confirmation_required", update)

        result = service.set_read_confirmation_required(_user(ADMIN_ID), WS_ID, POLICY_ID, True)

        update.assert_not_called()
        assert result == {
            "policyId": POLICY_ID,
            "workspaceId": WS_ID,
            "required": True,
            "readConfirmationVersion": 2,
        }

    def test_missing_policy_returns_404(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service.policy_repo, "get_policy_row", lambda *_: None)

        with pytest.raises(HTTPException) as exc:
            service.set_read_confirmation_required(_user(ADMIN_ID), WS_ID, POLICY_ID, True)
        assert exc.value.status_code == 404


class TestListReadConfirmations:
    def test_counts_only_active_members_and_puts_stale_version_in_pending(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.policy_repo,
            "get_policy_row",
            lambda *_: _policy_row(read_confirmation_required=True, read_confirmation_version=2),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_active_member_rows",
            lambda *_: [
                {"user_id": "owner-1", "role": "owner", "display_name": "Olive"},
                {"user_id": "rev-1", "role": "reviewer", "display_name": "Ben"},
                {"user_id": "rev-2", "role": "reviewer", "display_name": "Cara"},
            ],
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_policy_confirmation_rows",
            lambda *_: [
                {"user_id": "owner-1", "policy_version": 2, "confirmed_at": "2026-12-27T10:00:00Z"},
                {"user_id": "rev-1", "policy_version": 1, "confirmed_at": "2026-12-20T10:00:00Z"},
                # Former member answered version 2; kept in DB, NOT counted here.
                {
                    "user_id": "former-9",
                    "policy_version": 2,
                    "confirmed_at": "2026-12-26T10:00:00Z",
                },
            ],
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_profile_names",
            lambda _client, ids: {"owner-1": "Olive Profile"},
        )
        monkeypatch.setattr(service, "add_avatar_urls", lambda _admin, rows, **_: rows)

        result = service.list_read_confirmations(_user(ADMIN_ID), WS_ID, POLICY_ID)

        assert result["confirmedCount"] == 1
        assert result["totalCount"] == 3
        assert [p["userId"] for p in result["confirmed"]] == ["owner-1"]
        assert result["confirmed"][0]["displayName"] == "Olive Profile"
        assert [p["userId"] for p in result["pending"]] == ["rev-1", "rev-2"]
        assert result["pending"][0]["confirmedVersion"] == 1
        assert result["pending"][1]["confirmedVersion"] is None


class TestRoutes:
    def test_routes_validate_uuid_and_reject_extra_confirm_fields(self):
        app.dependency_overrides[get_current_user] = lambda: _user()
        try:
            client = TestClient(app)
            assert (
                client.get(
                    f"/api/v1/policies/not-a-uuid/read-confirmation?workspace_id={WS_ID}"
                ).status_code
                == 422
            )
            assert (
                client.post(
                    f"/api/v1/policies/{POLICY_ID}/read-confirmation/confirm?workspace_id={WS_ID}",
                    json={"expectedVersion": 2, "userId": str(uuid4())},
                ).status_code
                == 422
            )
            assert (
                client.patch(
                    f"/api/v1/policies/{POLICY_ID}/read-confirmation?workspace_id={WS_ID}",
                    json={"required": True, "extra": 1},
                ).status_code
                == 422
            )
        finally:
            app.dependency_overrides.clear()
