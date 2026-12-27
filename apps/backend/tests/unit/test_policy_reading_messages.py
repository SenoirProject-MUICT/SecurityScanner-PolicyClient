"""Unit tests for policy read request and remind messages (KAN-84)."""

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import notifications, workspace_members
from policydesk_api.services import policies as policies_service
from policydesk_api.services import policy_reading as service
from policydesk_api.services.notification_catalogue import CATALOGUE, render

WS_ID = str(uuid4())
POLICY_ID = str(uuid4())
OWNER_ID = str(uuid4())
ADMIN_ID = str(uuid4())
REV_1 = str(uuid4())
REV_2 = str(uuid4())


def _user(user_id: str = OWNER_ID, name: str = "Olive"):
    return SimpleNamespace(id=user_id, name=name, email="olive@example.test", supabase=MagicMock())


def _policy_row(**overrides) -> dict:
    base = {
        "id": POLICY_ID,
        "workspace_id": WS_ID,
        "name": "Using AI tools at work",
        "description": "Ask before pasting customer data.",
        "status": "active",
        "version": 1,
        "labels": [],
        "severity": "medium",
        "effective_from": None,
        "effective_until": None,
        "owner_id": OWNER_ID,
        "created_by": "Olive",
        "created_at": "2026-12-27T00:00:00+00:00",
        "updated_at": "2026-12-27T00:00:00+00:00",
        "read_confirmation_required": True,
        "read_confirmation_version": 2,
    }
    base.update(overrides)
    return base


class TestCatalogueAndFormatting:
    def test_catalogue_entry_is_personal_workspace_event_with_plan_wording(self):
        kind = CATALOGUE["workspace.policy_read_required"]
        assert kind.category == "workspace"
        assert kind.personal is True
        assert "workspace.policy_read_required" not in notifications.WORKSPACE_RULE_TYPES

        title, body, link = render(
            kind,
            {
                "workspace_id": WS_ID,
                "policy_id": POLICY_ID,
                "policy": "Using AI tools at work",
            },
        )
        assert title == "Please read “Using AI tools at work” and confirm"
        assert body == "Open the policy, read it, then choose “I have read this”."
        assert link == f"/{WS_ID}/policies/{POLICY_ID}"

    def test_titles_truncate_long_names_and_keep_special_chars(self):
        long_name = "Quarterly security review policy " * 8
        req_title = service.format_request_title(long_name)
        rem_title = service.format_reminder_title(long_name)
        assert len(req_title) <= 140
        assert len(rem_title) <= 140
        assert req_title.startswith("Please read “") and req_title.endswith("…” and confirm")
        assert rem_title.startswith("Reminder: please read “") and rem_title.endswith("…”")

        assert (
            service.format_reminder_title("  AI   tools\n{x} ")
            == "Reminder: please read “AI tools {x}”"
        )
        assert service.format_request_title("") == "Please read “Untitled policy” and confirm"

    def test_notify_many_supports_title_override_dedupes_users_and_respects_preferences(
        self, monkeypatch
    ):
        captured: dict = {}

        monkeypatch.setattr(notifications, "get_admin_client", lambda: object())
        monkeypatch.setattr(
            notifications.repo,
            "list_preferences",
            lambda _admin, user_ids: [
                {"user_id": REV_2, "app_enabled": True, "workspace_enabled": False}
            ],
        )

        def fake_insert(_admin, rows, dedupe):
            captured["rows"] = rows
            captured["dedupe"] = dedupe
            return [row["user_id"] for row in rows]

        monkeypatch.setattr(notifications.repo, "insert_rows_returning_users", fake_insert)

        written = notifications.notify_many(
            [REV_1, REV_1, REV_2],
            "workspace.policy_read_required",
            {"policy_id": POLICY_ID, "policy": "Using AI tools at work", "version": 2},
            workspace_id=WS_ID,
            actor_id=OWNER_ID,
            dedupe_key=f"policy-read-remind:{POLICY_ID}:2:1700000000",
            title="Reminder: please read “Using AI tools at work”",
        )

        assert written == 1
        assert captured["dedupe"] is True
        assert [row["user_id"] for row in captured["rows"]] == [REV_1]
        assert captured["rows"][0]["title"] == "Reminder: please read “Using AI tools at work”"
        assert (
            captured["rows"][0]["body"]
            == "Open the policy, read it, then choose “I have read this”."
        )
        assert captured["rows"][0]["link"] == f"/{WS_ID}/policies/{POLICY_ID}"


class TestRequestReads:
    def test_toggle_on_active_policy_requests_all_unconfirmed_active_members_including_author(
        self, monkeypatch
    ):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.policy_repo,
            "get_policy_row",
            lambda *_: _policy_row(read_confirmation_required=False),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "set_read_confirmation_required",
            lambda *_: _policy_row(read_confirmation_required=True, read_confirmation_version=2),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_active_member_rows",
            lambda *_: [
                {"user_id": OWNER_ID, "role": "owner", "display_name": "Olive"},
                {"user_id": REV_1, "role": "reviewer", "display_name": "Ben"},
                {"user_id": REV_2, "role": "reviewer", "display_name": "Cara"},
            ],
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_confirmed_user_ids",
            lambda *_: {REV_1},
        )
        sent = MagicMock(return_value=[OWNER_ID, REV_2])
        monkeypatch.setattr(service.notifications, "notify_many_written", sent)
        stale = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_stale_read_notifications", stale)

        service.set_read_confirmation_required(_user(OWNER_ID), WS_ID, POLICY_ID, True)

        sent.assert_called_once()
        args, kwargs = sent.call_args
        assert args[0] == [OWNER_ID, REV_2]
        assert args[1] == "workspace.policy_read_required"
        assert kwargs["workspace_id"] == WS_ID
        assert kwargs["actor_id"] == OWNER_ID
        assert kwargs["dedupe_key"] == f"policy-read:{POLICY_ID}:2"
        assert kwargs["title"] == "Please read “Using AI tools at work” and confirm"
        stale.assert_called_once()
        assert stale.call_args.args[1:] == (WS_ID, POLICY_ID, 2, [OWNER_ID, REV_2])

    def test_toggle_off_or_draft_policy_sends_nothing(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        sent = MagicMock(return_value=[OWNER_ID])
        monkeypatch.setattr(service.notifications, "notify_many_written", sent)

        monkeypatch.setattr(
            service.policy_repo,
            "get_policy_row",
            lambda *_: _policy_row(read_confirmation_required=True, status="active"),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "set_read_confirmation_required",
            lambda *_: _policy_row(read_confirmation_required=False, status="active"),
        )
        service.set_read_confirmation_required(_user(OWNER_ID), WS_ID, POLICY_ID, False)
        sent.assert_not_called()

        monkeypatch.setattr(
            service.policy_repo,
            "get_policy_row",
            lambda *_: _policy_row(read_confirmation_required=False, status="draft"),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "set_read_confirmation_required",
            lambda *_: _policy_row(read_confirmation_required=True, status="draft"),
        )
        service.set_read_confirmation_required(_user(OWNER_ID), WS_ID, POLICY_ID, True)
        sent.assert_not_called()

    def test_notification_failure_never_undoes_toggle_or_member_join(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.policy_repo,
            "get_policy_row",
            lambda *_: _policy_row(read_confirmation_required=False),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "set_read_confirmation_required",
            lambda *_: _policy_row(read_confirmation_required=True),
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_active_member_rows",
            MagicMock(side_effect=RuntimeError("boom")),
        )

        result = service.set_read_confirmation_required(_user(OWNER_ID), WS_ID, POLICY_ID, True)
        assert result["required"] is True

        monkeypatch.setattr(
            service.reading_repo,
            "list_required_active_policy_rows",
            MagicMock(side_effect=RuntimeError("boom")),
        )
        assert service.request_reads_for_member(WS_ID, REV_1) == 0

    def test_request_reads_for_policies_rechecks_members_and_skips_inactive(self, monkeypatch):
        p2 = str(uuid4())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        list_members = MagicMock(
            side_effect=[
                [{"user_id": OWNER_ID}, {"user_id": REV_1}],
                [{"user_id": OWNER_ID}],
            ]
        )
        monkeypatch.setattr(service.reading_repo, "list_active_member_rows", list_members)
        monkeypatch.setattr(
            service.reading_repo,
            "list_required_active_policy_rows",
            lambda _admin, _ws, policy_ids=None: [
                _policy_row(id=POLICY_ID, read_confirmation_version=2),
                _policy_row(id=p2, status="inactive", read_confirmation_version=1),
            ],
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_confirmed_user_ids",
            lambda _admin, _ws, _pid, _ver: {OWNER_ID},
        )
        sent = MagicMock(return_value=[REV_1])
        monkeypatch.setattr(service.notifications, "notify_many_written", sent)
        deleted = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_notifications_for_users", deleted)
        stale = MagicMock(return_value=0)
        monkeypatch.setattr(service.reading_repo, "delete_stale_read_notifications", stale)

        # REV_1 was removed between reading members and finishing the write -> row deleted!
        assert service.request_reads_for_policies(WS_ID, [POLICY_ID, p2], actor_id=OWNER_ID) == 0
        assert list_members.call_count == 2
        sent.assert_called_once()
        assert sent.call_args.args[0] == [REV_1]
        assert sent.call_args.kwargs["dedupe_key"] == f"policy-read:{POLICY_ID}:2"
        deleted.assert_called_once()
        assert deleted.call_args.args[1:] == (WS_ID, f"policy-read:{POLICY_ID}:2", [REV_1])
        stale.assert_not_called()

    def test_request_reads_for_policy_deletes_rows_for_member_removed_mid_flight(self, monkeypatch):
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "list_active_member_rows",
            MagicMock(
                side_effect=[
                    [{"user_id": OWNER_ID}, {"user_id": REV_1}],
                    [{"user_id": OWNER_ID}],
                ]
            ),
        )
        monkeypatch.setattr(service.reading_repo, "list_confirmed_user_ids", lambda *_: set())
        monkeypatch.setattr(
            service.notifications, "notify_many_written", lambda *_, **__: [OWNER_ID, REV_1]
        )
        deleted = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_notifications_for_users", deleted)
        stale = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_stale_read_notifications", stale)

        count = service.request_reads_for_policy(_policy_row(read_confirmation_version=3))
        assert count == 1
        deleted.assert_called_once()
        assert deleted.call_args.args[1:] == (WS_ID, f"policy-read:{POLICY_ID}:3", [REV_1])
        stale.assert_called_once()
        assert stale.call_args.args[1:] == (WS_ID, POLICY_ID, 3, [OWNER_ID])

    def test_request_reads_for_member_skips_already_confirmed_and_deletes_if_removed(
        self, monkeypatch
    ):
        p2 = str(uuid4())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "list_required_active_policy_rows",
            lambda _admin, _ws, policy_ids=None: [
                _policy_row(id=POLICY_ID, name="AI policy", read_confirmation_version=2),
                _policy_row(id=p2, name="Secrets", read_confirmation_version=3),
            ],
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_my_confirmation_rows",
            lambda *_: [
                {
                    "policy_id": POLICY_ID,
                    "policy_version": 2,
                    "confirmed_at": "2026-12-27T00:00:00Z",
                },
                {"policy_id": p2, "policy_version": 2, "confirmed_at": "2026-12-20T00:00:00Z"},
            ],
        )
        monkeypatch.setattr(
            service.reading_repo,
            "list_active_member_rows",
            lambda *_: [{"user_id": REV_1}],
        )
        stale = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_stale_read_notifications", stale)
        sent = MagicMock(return_value=[REV_1])
        monkeypatch.setattr(service.notifications, "notify_many_written", sent)

        assert service.request_reads_for_member(WS_ID, REV_1) == 1
        sent.assert_called_once()
        assert sent.call_args.args[0] == [REV_1]
        assert sent.call_args.kwargs["dedupe_key"] == f"policy-read:{p2}:3"
        stale.assert_called_once()

        # If member was removed while sending, delete the written row and return 0.
        monkeypatch.setattr(service.reading_repo, "list_active_member_rows", lambda *_: [])
        deleted = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_notifications_for_users", deleted)
        stale.reset_mock()
        assert service.request_reads_for_member(WS_ID, REV_1) == 0
        deleted.assert_called_once()
        assert deleted.call_args.args[1:] == (WS_ID, f"policy-read:{p2}:3", [REV_1])
        stale.assert_not_called()


class TestRemindReadConfirmations:
    def test_claimed_sends_reminder_copy_and_returns_counts_without_names(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "claim_policy_read_reminder",
            lambda *_: {
                "result": "claimed",
                "policy_name": "Using AI tools at work",
                "read_confirmation_version": 2,
                "pending_user_ids": [REV_1, REV_2],
                "reminded_at": "2026-12-28T01:00:00+00:00",
                "next_remind_at": "2026-12-29T01:00:00+00:00",
            },
        )
        sent = MagicMock(return_value=[REV_1, REV_2])
        monkeypatch.setattr(service.notifications, "notify_many_written", sent)
        # REV_2 left while reminders were written -> deleted and subtracted from remindedCount.
        monkeypatch.setattr(
            service.reading_repo,
            "list_active_member_rows",
            lambda *_: [{"user_id": OWNER_ID}, {"user_id": REV_1}],
        )
        deleted = MagicMock(return_value=1)
        monkeypatch.setattr(service.reading_repo, "delete_notifications_for_users", deleted)

        result = service.remind_read_confirmations(_user(ADMIN_ID), WS_ID, POLICY_ID)

        assert result == {
            "policyId": POLICY_ID,
            "workspaceId": WS_ID,
            "readConfirmationVersion": 2,
            "remindedCount": 1,
            "pendingCount": 2,
            "nextRemindAt": "2026-12-29T01:00:00+00:00",
        }
        assert REV_1 not in str(result) and REV_2 not in str(result)
        sent.assert_called_once()
        args, kwargs = sent.call_args
        assert args[0] == [REV_1, REV_2]
        assert args[1] == "workspace.policy_read_required"
        assert kwargs["title"] == "Reminder: please read “Using AI tools at work”"
        assert kwargs["actor_id"] == ADMIN_ID
        assert kwargs["raise_on_error"] is True
        assert kwargs["dedupe_key"].startswith(f"policy-read-remind:{POLICY_ID}:2:")
        deleted.assert_called_once()
        assert deleted.call_args.args[3] == [REV_2]

    def test_send_failure_releases_slot_and_returns_503(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "claim_policy_read_reminder",
            lambda *_: {
                "result": "claimed",
                "policy_name": "Using AI tools at work",
                "read_confirmation_version": 2,
                "pending_user_ids": [REV_1],
                "reminded_at": "2026-12-28T01:00:00+00:00",
                "next_remind_at": "2026-12-29T01:00:00+00:00",
            },
        )
        monkeypatch.setattr(
            service.notifications,
            "notify_many_written",
            MagicMock(side_effect=RuntimeError("db write failed")),
        )
        released = MagicMock(return_value=True)
        monkeypatch.setattr(service.reading_repo, "release_policy_read_reminder", released)

        with pytest.raises(HTTPException) as exc:
            service.remind_read_confirmations(_user(ADMIN_ID), WS_ID, POLICY_ID)

        assert exc.value.status_code == 503
        assert exc.value.detail == "Couldn’t send the reminder. Try again."
        released.assert_called_once()
        assert released.call_args.args[1:] == (WS_ID, POLICY_ID, "2026-12-28T01:00:00+00:00")

    def test_all_muted_returns_200_zero_without_releasing_slot(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "claim_policy_read_reminder",
            lambda *_: {
                "result": "claimed",
                "policy_name": "Using AI tools at work",
                "read_confirmation_version": 2,
                "pending_user_ids": [REV_1],
                "reminded_at": "2026-12-28T01:00:00+00:00",
                "next_remind_at": "2026-12-29T01:00:00+00:00",
            },
        )
        monkeypatch.setattr(service.notifications, "notify_many_written", lambda *_, **__: [])
        released = MagicMock()
        monkeypatch.setattr(service.reading_repo, "release_policy_read_reminder", released)

        result = service.remind_read_confirmations(_user(ADMIN_ID), WS_ID, POLICY_ID)
        assert result["remindedCount"] == 0
        assert result["pendingCount"] == 1
        released.assert_not_called()

    def test_nobody_pending_returns_zero_without_sending(self, monkeypatch):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo,
            "claim_policy_read_reminder",
            lambda *_: {
                "result": "nobody_pending",
                "policy_name": "Using AI tools at work",
                "read_confirmation_version": 2,
                "next_remind_at": None,
            },
        )
        sent = MagicMock()
        monkeypatch.setattr(service.notifications, "notify_many", sent)

        result = service.remind_read_confirmations(_user(ADMIN_ID), WS_ID, POLICY_ID)
        assert result == {
            "policyId": POLICY_ID,
            "workspaceId": WS_ID,
            "readConfirmationVersion": 2,
            "remindedCount": 0,
            "pendingCount": 0,
            "nextRemindAt": None,
        }
        sent.assert_not_called()

    @pytest.mark.parametrize(
        ("rpc_result", "status_code", "reason"),
        [
            ({"result": "not_found"}, 404, None),
            ({"result": "forbidden"}, 403, None),
            ({"result": "not_required"}, 409, "not_required"),
            ({"result": "not_active"}, 409, "not_active"),
            (
                {
                    "result": "cooldown",
                    "next_remind_at": "2026-12-29T01:00:00+00:00",
                },
                409,
                "cooldown",
            ),
        ],
    )
    def test_maps_rpc_refusals(self, monkeypatch, rpc_result, status_code, reason):
        monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(service, "get_admin_client", MagicMock)
        monkeypatch.setattr(
            service.reading_repo, "claim_policy_read_reminder", lambda *_: rpc_result
        )

        with pytest.raises(HTTPException) as exc:
            service.remind_read_confirmations(_user(ADMIN_ID), WS_ID, POLICY_ID)

        assert exc.value.status_code == status_code
        if reason is not None:
            assert exc.value.detail["reason"] == reason
        if reason == "cooldown":
            assert exc.value.detail["nextRemindAt"] == "2026-12-29T01:00:00+00:00"
            assert (
                exc.value.detail["message"] == "Reminded today. You can remind them again tomorrow."
            )

    def test_route_validates_uuid(self):
        app.dependency_overrides[get_current_user] = lambda: _user()
        try:
            client = TestClient(app)
            assert (
                client.post(
                    f"/api/v1/policies/not-a-uuid/read-confirmations/remind?workspace_id={WS_ID}"
                ).status_code
                == 422
            )
        finally:
            app.dependency_overrides.clear()


class TestPolicyAndMemberHooks:
    def test_update_policy_requests_only_when_read_version_changes_or_becomes_active(
        self, monkeypatch
    ):
        monkeypatch.setattr(policies_service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(policies_service, "get_admin_client", MagicMock)
        monkeypatch.setattr(policies_service, "_record_activity", MagicMock())
        monkeypatch.setattr(policies_service, "_record_event", MagicMock())
        monkeypatch.setattr(policies_service.repository, "get_review_enabled", lambda *_: False)
        req_reads = MagicMock()
        monkeypatch.setattr(policies_service.policy_reading, "request_reads_for_policy", req_reads)

        existing = _policy_row(
            status="active", version=1, read_confirmation_required=True, read_confirmation_version=1
        )
        monkeypatch.setattr(policies_service, "_get_policy", lambda *_: existing)
        monkeypatch.setattr(
            policies_service,
            "_transition",
            lambda *_args, **_kwargs: _policy_row(
                status="active",
                version=2,
                name="Renamed AI policy",
                read_confirmation_required=True,
                read_confirmation_version=2,
            ),
        )
        payload = SimpleNamespace(
            expected_version=1,
            model_dump=lambda by_alias=False: {
                "name": "Renamed AI policy",
                "description": existing["description"],
                "labels": [],
                "severity": "medium",
                "effective_from": None,
                "effective_until": None,
                "status": "active",
                "expected_version": 1,
                "base_labels": [],
                "local_date": None,
            },
        )
        policies_service.update_policy(_user(), WS_ID, POLICY_ID, payload)
        req_reads.assert_called_once()

        # Severity-only edit keeps read_confirmation_version -> no notification.
        req_reads.reset_mock()
        monkeypatch.setattr(
            policies_service,
            "_transition",
            lambda *_args, **_kwargs: _policy_row(
                status="active",
                version=2,
                severity="high",
                read_confirmation_required=True,
                read_confirmation_version=1,
            ),
        )
        policies_service.update_policy(_user(), WS_ID, POLICY_ID, payload)
        req_reads.assert_not_called()

    def test_publish_approve_status_and_bulk_activate_trigger_requests(self, monkeypatch):
        monkeypatch.setattr(policies_service, "require_security_admin_or_owner", MagicMock())
        monkeypatch.setattr(policies_service, "_require_writer", MagicMock())
        monkeypatch.setattr(policies_service, "_require_review", MagicMock())
        monkeypatch.setattr(policies_service, "get_admin_client", MagicMock)
        monkeypatch.setattr(policies_service, "_record_activity", MagicMock())
        monkeypatch.setattr(policies_service, "_record_event", MagicMock())
        monkeypatch.setattr(policies_service.repository, "get_review_enabled", lambda *_: False)
        req_one = MagicMock()
        req_many = MagicMock()
        monkeypatch.setattr(policies_service.policy_reading, "request_reads_for_policy", req_one)
        monkeypatch.setattr(policies_service.policy_reading, "request_reads_for_policies", req_many)

        # Publish draft -> active.
        monkeypatch.setattr(policies_service, "_get_policy", lambda *_: _policy_row(status="draft"))
        monkeypatch.setattr(
            policies_service, "_transition", lambda *_a, **_kw: _policy_row(status="active")
        )
        policies_service.publish_policy(_user(), WS_ID, POLICY_ID)
        assert req_one.call_count == 1

        # Approve pending -> active.
        monkeypatch.setattr(
            policies_service,
            "_get_policy",
            lambda *_: _policy_row(status="pending", submitted_by=ADMIN_ID),
        )
        policies_service.approve_policy(_user(), WS_ID, POLICY_ID, "ok", 1)
        assert req_one.call_count == 2

        # Turn on inactive -> active; turn off sends nothing.
        monkeypatch.setattr(
            policies_service, "_get_policy", lambda *_: _policy_row(status="inactive")
        )
        policies_service.set_policy_status(_user(), WS_ID, POLICY_ID, "active")
        assert req_one.call_count == 3

        monkeypatch.setattr(
            policies_service, "_get_policy", lambda *_: _policy_row(status="active")
        )
        monkeypatch.setattr(
            policies_service, "_transition", lambda *_a, **_kw: _policy_row(status="inactive")
        )
        policies_service.set_policy_status(_user(), WS_ID, POLICY_ID, "inactive")
        assert req_one.call_count == 3

        # Bulk activate calls request_reads_for_policies for changed items only.
        p2 = str(uuid4())
        monkeypatch.setattr(
            policies_service.repository,
            "get_bulk_policy_rows",
            lambda *_: [
                {"id": POLICY_ID, "status": "inactive", "updated_at": "2026-12-27T00:00:00+00:00"},
                {"id": p2, "status": "active", "updated_at": "2026-12-27T00:00:00+00:00"},
            ],
        )
        monkeypatch.setattr(
            policies_service.repository,
            "apply_policy_changes",
            lambda *_: [{"id": POLICY_ID, "result": "changed"}],
        )
        bulk_payload = SimpleNamespace(
            action="activate",
            local_date=None,
            items=[
                SimpleNamespace(id=POLICY_ID, updated_at=None),
                SimpleNamespace(id=p2, updated_at=None),
            ],
        )
        policies_service.bulk_change(_user(), WS_ID, bulk_payload)
        req_many.assert_called_once_with(WS_ID, [POLICY_ID], actor_id=OWNER_ID)

    def test_accept_invite_and_join_code_ask_new_member(self, monkeypatch):
        asked = MagicMock()
        monkeypatch.setattr(workspace_members.policy_reading, "request_reads_for_member", asked)
        monkeypatch.setattr(workspace_members.notifications, "notify_workspace", MagicMock())
        monkeypatch.setattr(workspace_members, "_user_has_other_active_default", lambda *_: True)
        monkeypatch.setattr(
            workspace_members,
            "_execute_membership_write",
            lambda fn: fn(),
        )
        invite_id = str(uuid4())
        admin = MagicMock()
        monkeypatch.setattr(
            workspace_members,
            "_maybe_data",
            lambda *_: {"id": invite_id, "workspace_id": WS_ID},
        )
        workspace_members._accept_invite(admin, _user(REV_1, "Ben"), invite_id)
        asked.assert_called_once_with(WS_ID, REV_1)
