"""Unit tests for KAN-122 (B3) announcements: validation, rights, rules, bell text, OpenAPI."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.errors import CodedError
from policydesk_api.main import app
from policydesk_api.schemas.announcements import (
    AnnouncementAcknowledgeInput,
    AnnouncementCreateInput,
    AnnouncementUpdateInput,
)
from policydesk_api.services import announcements as service
from policydesk_api.services import notifications
from policydesk_api.services.notification_catalogue import CATALOGUE

WS_A = str(uuid4())
WS_B = str(uuid4())
ANN_ID = str(uuid4())
OWNER_ID = str(uuid4())
ADMIN_ID = str(uuid4())
REVIEWER_ID = str(uuid4())
OUTSIDER_ID = str(uuid4())
REMOVED_ID = str(uuid4())
PLATFORM_OWNER_ID = str(uuid4())

NOW = datetime(2027, 1, 10, 12, 0, tzinfo=UTC)


def _user(user_id: str, name: str = "Member") -> AuthenticatedUser:
    return AuthenticatedUser(
        id=user_id,
        email=f"{user_id}@example.com",
        name=name,
        access_token="token",
        supabase=object(),
    )


def _row(**overrides) -> dict:
    base = {
        "id": ANN_ID,
        "workspace_id": WS_A,
        "level": "normal",
        "headline": "Planned maintenance",
        "details": "Zentra will be paused briefly.",
        "link_url": "https://example.com/status",
        "starts_at": (NOW - timedelta(hours=1)).isoformat(),
        "ends_at": (NOW + timedelta(days=3)).isoformat(),
        "ended_at": None,
        "version": 1,
        "created_by": OWNER_ID,
        "created_by_name": "Alex Morgan",
        "created_at": (NOW - timedelta(hours=1)).isoformat(),
        "updated_at": (NOW - timedelta(hours=1)).isoformat(),
    }
    base.update(overrides)
    return base


# --- input validation ---


def test_create_accepts_valid_normal_and_important_announcements():
    normal = AnnouncementCreateInput(
        level="normal",
        headline="  Office network upgrade  ",
        details="Line 1\r\nLine 2\tinfo",
        linkUrl="https://status.example.com/upgrade?id=1",
        startsAt=NOW,
        endsAt=NOW + timedelta(days=30),
    )
    assert normal.headline == "Office network upgrade"
    assert normal.details == "Line 1\nLine 2\tinfo"
    assert normal.link_url == "https://status.example.com/upgrade?id=1"

    important = AnnouncementCreateInput(
        level="important",
        headline="Security check tomorrow",
        details="",
        linkUrl="   ",
        startsAt=NOW,
        endsAt=NOW + timedelta(days=14),
    )
    assert important.link_url is None


@pytest.mark.parametrize(
    "headline", ["", "   ", "a" * 91, "line1\nline2", "bad\x00text", "bad\rtext"]
)
def test_headline_validation_rejects_bad_values(headline: str):
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline=headline,
            endsAt=NOW + timedelta(days=1),
        )


@pytest.mark.parametrize("details", ["a" * 1001, "bad\x00text", "bad\x07bell", "bad\x7fdel"])
def test_details_validation_rejects_bad_values(details: str):
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline="Valid headline",
            details=details,
            endsAt=NOW + timedelta(days=1),
        )


@pytest.mark.parametrize(
    "link",
    [
        "http://example.com",
        "HTTPS://example.com",
        "javascript:alert(1)",
        "data:text/html,hi",
        "ftp://example.com/file",
        "//evil.example.com",
        "https://",
        "https:///path",
        "https://user@example.com",
        "https://user:pass@example.com",
        "https://@example.com",
        "https://example.com:notaport",
        "https://example.com/has space",
        "https://example.com\\backslash",
        "https://example.com/" + "a" * 2048,
    ],
)
def test_link_validation_rejects_non_https_and_credentials(link: str):
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline="Valid headline",
            linkUrl=link,
            endsAt=NOW + timedelta(days=1),
        )


def test_date_rules_require_timezone_order_and_important_14_day_cap():
    # Missing end date
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(level="normal", headline="No end")  # type: ignore[call-arg]

    # Naive timestamp rejected
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline="Naive end",
            endsAt=datetime(2027, 1, 12, 12, 0),
        )

    # End before or equal to start rejected
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline="Inverted",
            startsAt=NOW,
            endsAt=NOW,
        )

    # Important > 14 days rejected
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="important",
            headline="Too long",
            startsAt=NOW,
            endsAt=NOW + timedelta(days=14, seconds=1),
        )


def test_update_and_acknowledge_inputs_are_strict():
    upd = AnnouncementUpdateInput(linkUrl=None, requireReconfirm=True)
    assert "link_url" in upd.model_fields_set
    assert upd.link_url is None
    assert upd.require_reconfirm is True

    with pytest.raises(ValidationError):
        AnnouncementUpdateInput(requireReconfirm="yes")  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        AnnouncementUpdateInput(extraField="nope")  # type: ignore[call-arg]

    with pytest.raises(ValidationError):
        AnnouncementAcknowledgeInput(version=0)

    with pytest.raises(ValidationError):
        AnnouncementAcknowledgeInput(version="1")  # type: ignore[arg-type]


def test_plain_text_preserves_mentions_and_html_literally():
    created = AnnouncementCreateInput(
        level="normal",
        headline="@everyone <script>alert(1)</script>",
        details="Ask @here about <b>this</b>.",
        startsAt=NOW,
        endsAt=NOW + timedelta(days=2),
    )
    assert created.headline == "@everyone <script>alert(1)</script>"
    assert created.details == "Ask @here about <b>this</b>."


# --- rights matrix ---


@pytest.fixture
def fake_memberships(monkeypatch):
    members = {
        (WS_A, OWNER_ID): {"role": "owner", "status": "active", "display_name": "Alex"},
        (WS_A, ADMIN_ID): {"role": "security_admin", "status": "active", "display_name": "Sam"},
        (WS_A, REVIEWER_ID): {"role": "reviewer", "status": "active", "display_name": "Priya"},
        (WS_A, REMOVED_ID): {"role": "owner", "status": "disabled", "display_name": "Old Owner"},
        (WS_B, OUTSIDER_ID): {"role": "owner", "status": "active", "display_name": "Other"},
    }
    monkeypatch.setattr(
        "policydesk_api.core.permissions.get_membership_row",
        lambda _client, ws_id, user_id: members.get((ws_id, user_id)),
    )
    monkeypatch.setattr(
        service.platform_setup,
        "is_platform_owner",
        lambda user_id: user_id == PLATFORM_OWNER_ID,
    )
    return members


@pytest.mark.parametrize(
    ("user_id", "allowed"),
    [
        (OWNER_ID, True),
        (ADMIN_ID, True),
        (REVIEWER_ID, True),
        (OUTSIDER_ID, False),
        (REMOVED_ID, False),
        (PLATFORM_OWNER_ID, False),
    ],
)
def test_workspace_reader_rights(fake_memberships, user_id: str, allowed: bool):
    user = _user(user_id)
    if allowed:
        service.require_workspace_announcement_reader(user, WS_A)
    else:
        with pytest.raises(HTTPException) as exc:
            service.require_workspace_announcement_reader(user, WS_A)
        assert exc.value.status_code == 403


@pytest.mark.parametrize(
    ("user_id", "allowed"),
    [
        (OWNER_ID, True),
        (ADMIN_ID, False),
        (REVIEWER_ID, False),
        (OUTSIDER_ID, False),
        (REMOVED_ID, False),
        (PLATFORM_OWNER_ID, False),
    ],
)
def test_workspace_writer_and_confirmations_rights(fake_memberships, user_id: str, allowed: bool):
    user = _user(user_id)
    if allowed:
        service.require_workspace_announcement_writer(user, WS_A)
        service.require_workspace_announcement_confirmations_viewer(user, WS_A)
    else:
        with pytest.raises(HTTPException) as exc_w:
            service.require_workspace_announcement_writer(user, WS_A)
        assert exc_w.value.status_code == 403
        with pytest.raises(HTTPException) as exc_c:
            service.require_workspace_announcement_confirmations_viewer(user, WS_A)
        assert exc_c.value.status_code == 403


@pytest.mark.parametrize(
    ("user_id", "allowed"),
    [
        (PLATFORM_OWNER_ID, True),
        (OWNER_ID, False),
        (ADMIN_ID, False),
        (REVIEWER_ID, False),
        (OUTSIDER_ID, False),
        (REMOVED_ID, False),
    ],
)
def test_platform_manager_rights(fake_memberships, user_id: str, allowed: bool):
    user = _user(user_id)
    if allowed:
        service.require_platform_announcement_manager(user)
    else:
        with pytest.raises(HTTPException) as exc:
            service.require_platform_announcement_manager(user)
        assert exc.value.status_code == 403


def test_signed_out_caller_is_rejected_on_every_announcement_route():
    client = TestClient(app)
    prefix = "/api/v1"
    requests = [
        ("GET", f"{prefix}/workspaces/{WS_A}/announcements"),
        ("POST", f"{prefix}/workspaces/{WS_A}/announcements"),
        ("GET", f"{prefix}/workspaces/{WS_A}/announcements/{ANN_ID}"),
        ("PATCH", f"{prefix}/workspaces/{WS_A}/announcements/{ANN_ID}"),
        ("POST", f"{prefix}/workspaces/{WS_A}/announcements/{ANN_ID}/end"),
        ("DELETE", f"{prefix}/workspaces/{WS_A}/announcements/{ANN_ID}"),
        ("GET", f"{prefix}/workspaces/{WS_A}/announcements/{ANN_ID}/confirmations"),
        ("GET", f"{prefix}/platform/announcements"),
        ("POST", f"{prefix}/platform/announcements"),
        ("PATCH", f"{prefix}/platform/announcements/{ANN_ID}"),
        ("POST", f"{prefix}/platform/announcements/{ANN_ID}/end"),
        ("DELETE", f"{prefix}/platform/announcements/{ANN_ID}"),
        ("GET", f"{prefix}/platform/announcements/{ANN_ID}/confirmations"),
        ("GET", f"{prefix}/me/announcements"),
        ("GET", f"{prefix}/me/announcements/{ANN_ID}"),
        ("POST", f"{prefix}/me/announcements/{ANN_ID}/acknowledge"),
    ]
    for method, url in requests:
        response = client.request(method, url, json={})
        assert response.status_code == 401, f"{method} {url} -> {response.status_code}"


# --- state, receipts, and privacy ---


def test_clock_state_and_receipt_matching():
    scheduled = _row(
        starts_at=(NOW + timedelta(hours=2)).isoformat(),
        ends_at=(NOW + timedelta(days=2)).isoformat(),
    )
    active = _row()
    ended_by_clock = _row(ends_at=(NOW - timedelta(seconds=1)).isoformat())
    ended_manually = _row(ended_at=(NOW - timedelta(minutes=5)).isoformat())

    assert service.announcement_state(scheduled, NOW) == "scheduled"
    assert service.announcement_state(active, NOW) == "active"
    assert service.announcement_state(ended_by_clock, NOW) == "ended"
    assert service.announcement_state(ended_manually, NOW) == "ended"

    old_receipt = {
        "announcement_id": ANN_ID,
        "announcement_version": 1,
        "action": "confirmed",
        "acknowledged_at": NOW.isoformat(),
    }
    presented_v2 = service.present_announcement(_row(version=2), old_receipt, NOW)
    assert presented_v2["needsAcknowledgement"] is True
    assert presented_v2["acknowledgedVersion"] is None

    presented_v1 = service.present_announcement(_row(version=1), old_receipt, NOW)
    assert presented_v1["needsAcknowledgement"] is False
    assert presented_v1["acknowledgedVersion"] == 1


def test_acknowledge_maps_outcomes_cleanly(monkeypatch):
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    user = _user(REVIEWER_ID)

    monkeypatch.setattr(
        service.repo,
        "acknowledge_announcement",
        lambda *_args: {
            "result": "already_recorded",
            "version": 2,
            "action": "confirmed",
            "acknowledged_at": NOW.isoformat(),
        },
    )
    res = service.acknowledge(user, ANN_ID, 2)
    assert res["alreadyAcknowledged"] is True
    assert res["version"] == 2

    monkeypatch.setattr(
        service.repo,
        "acknowledge_announcement",
        lambda *_args: {"result": "version_conflict", "current_version": 3},
    )
    with pytest.raises(CodedError) as exc:
        service.acknowledge(user, ANN_ID, 2)
    assert exc.value.status_code == 409
    assert exc.value.code == "announcement_version_conflict"

    monkeypatch.setattr(
        service.repo,
        "acknowledge_announcement",
        lambda *_args: {"result": "not_active"},
    )
    with pytest.raises(CodedError) as exc_na:
        service.acknowledge(user, ANN_ID, 2)
    assert exc_na.value.status_code == 409
    assert exc_na.value.code == "announcement_not_active"


def test_platform_confirmations_returns_only_numbers(fake_memberships, monkeypatch):
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        service.repo,
        "get_platform_announcement",
        lambda _client, _id: _row(workspace_id=None, level="important", version=2),
    )
    monkeypatch.setattr(service.repo, "count_announcement_confirmations", lambda *_args: 7)
    monkeypatch.setattr(service.repo, "count_announcement_recipients", lambda *_args: 15)

    result = service.get_platform_confirmations(_user(PLATFORM_OWNER_ID), ANN_ID)
    assert set(result.keys()) == {
        "announcementId",
        "version",
        "level",
        "confirmedCount",
        "totalUsers",
    }
    assert result["confirmedCount"] == 7
    assert result["totalUsers"] == 15


# --- bell notifications ---


def test_bell_catalogue_entries_stay_outside_workspace_rules():
    assert "workspace.announcement" in CATALOGUE
    assert "app.announcement" in CATALOGUE
    assert CATALOGUE["workspace.announcement"].personal is True
    assert "workspace.announcement" not in notifications.WORKSPACE_RULE_TYPES
    assert "app.announcement" not in notifications.WORKSPACE_RULE_TYPES


def test_bell_title_and_body_are_truncated_to_db_limits():
    title = service.format_bell_title(
        scope="platform",
        level="important",
        actor_name="A" * 80,
        headline="B" * 90,
    )
    body = service.format_bell_body("C" * 1000)
    assert 1 <= len(title) <= 140
    assert body is not None and len(body) <= 280
    assert service.format_bell_body("   ") is None


def test_openapi_documents_announcement_routes():
    paths = app.openapi()["paths"]
    for path in (
        "/api/v1/workspaces/{workspace_id}/announcements",
        "/api/v1/workspaces/{workspace_id}/announcements/{announcement_id}",
        "/api/v1/workspaces/{workspace_id}/announcements/{announcement_id}/end",
        "/api/v1/workspaces/{workspace_id}/announcements/{announcement_id}/confirmations",
        "/api/v1/platform/announcements",
        "/api/v1/platform/announcements/{announcement_id}",
        "/api/v1/platform/announcements/{announcement_id}/end",
        "/api/v1/platform/announcements/{announcement_id}/confirmations",
        "/api/v1/me/announcements",
        "/api/v1/me/announcements/{announcement_id}",
        "/api/v1/me/announcements/{announcement_id}/acknowledge",
    ):
        assert path in paths, f"missing OpenAPI path: {path}"


def test_edit_rejects_ended_announcement(fake_memberships, monkeypatch):
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        service.repo,
        "get_workspace_announcement",
        lambda _client, _ws, _id: _row(ended_at=NOW.isoformat()),
    )
    with pytest.raises(CodedError) as exc:
        service.update_workspace_announcement(
            _user(OWNER_ID), WS_A, ANN_ID, AnnouncementUpdateInput(headline="New")
        )
    assert exc.value.status_code == 409
    assert exc.value.code == "announcement_ended"


def test_create_uses_profile_display_name_not_email_prefix(fake_memberships, monkeypatch):
    captured: dict = {}
    monkeypatch.setattr(service, "get_admin_client", lambda: SimpleNamespace())
    monkeypatch.setattr(service.repo, "get_profile_display_name", lambda _admin, _uid: None)
    monkeypatch.setattr(
        service.repo,
        "insert_announcement",
        lambda _admin, values: captured.update(values) or {**_row(), **values, "id": ANN_ID},
    )
    monkeypatch.setattr(service, "_notify_announcement", lambda *_args, **_kwargs: 0)

    user = AuthenticatedUser(
        id=OWNER_ID,
        email="secret-person@company.example",
        name="secret-person",
        access_token="token",
        supabase=object(),
    )
    service.create_workspace_announcement(
        user,
        WS_A,
        AnnouncementCreateInput(
            level="normal",
            headline="Hello team",
            endsAt=datetime.now(UTC) + timedelta(days=3),
        ),
    )
    assert "secret-person" not in captured["created_by_name"]
    assert captured["created_by_name"] == "Workspace owner"


def test_audit_log_schema_accepts_announcements_category():
    from policydesk_api.schemas.audit_log import AuditLogPage

    page = AuditLogPage.model_validate(
        {
            "items": [
                {
                    "id": "1",
                    "occurred_at": NOW.isoformat(),
                    "actor": {"kind": "user", "id": OWNER_ID, "name": "Alex", "role": "owner"},
                    "category": "announcements",
                    "action": "announcement.created",
                    "outcome": "succeeded",
                    "target": {"type": "announcement", "id": ANN_ID, "label": ""},
                    "details": {"scope": "workspace", "level": "normal", "version": 1},
                }
            ],
            "next_cursor": None,
        }
    )
    assert page.items[0].category == "announcements"


def test_promoting_normal_to_important_advances_version_and_notifies(fake_memberships, monkeypatch):
    captured: dict = {}
    notified: list[dict] = []
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        service.repo,
        "get_workspace_announcement",
        lambda _client, _ws, _id: _row(
            level="normal",
            version=1,
            starts_at=(datetime.now(UTC) - timedelta(hours=1)).isoformat(),
            ends_at=(datetime.now(UTC) + timedelta(days=3)).isoformat(),
        ),
    )

    def fake_update(_admin, _id, values, **_kwargs):
        captured.update(values)
        return {
            **_row(
                level="important",
                version=values["version"],
                starts_at=(datetime.now(UTC) - timedelta(hours=1)).isoformat(),
                ends_at=(datetime.now(UTC) + timedelta(days=3)).isoformat(),
            )
        }

    monkeypatch.setattr(service.repo, "update_announcement", fake_update)
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_args: [])
    monkeypatch.setattr(
        service,
        "_notify_announcement",
        lambda row, **_kwargs: notified.append(row) or 1,
    )

    result = service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(level="important", requireReconfirm=False),
    )
    assert captured["version"] == 2
    assert result["version"] == 2
    assert len(notified) == 1


def test_concurrent_update_stale_version_returns_conflict(fake_memberships, monkeypatch):
    seen_kwargs: dict = {}
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    existing = _row(
        version=1,
        starts_at=(datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        ends_at=(datetime.now(UTC) + timedelta(days=3)).isoformat(),
    )
    monkeypatch.setattr(
        service.repo,
        "get_workspace_announcement",
        lambda _client, _ws, _id: existing if not seen_kwargs else {**existing, "version": 2},
    )

    def fake_update(_admin, _id, _values, **kwargs):
        seen_kwargs.update(kwargs)
        return None

    monkeypatch.setattr(service.repo, "update_announcement", fake_update)
    with pytest.raises(CodedError) as exc:
        service.update_workspace_announcement(
            _user(OWNER_ID),
            WS_A,
            ANN_ID,
            AnnouncementUpdateInput(headline="Edited", requireReconfirm=True),
        )
    assert seen_kwargs.get("expected_version") == 1
    assert seen_kwargs.get("only_if_not_ended") is True
    assert exc.value.status_code == 409
    assert exc.value.code == "announcement_version_conflict"


def test_repository_paginates_active_announcements_and_receipts():
    from policydesk_api.repositories import announcements as repo

    class FakeQuery:
        def __init__(self, rows: list[dict]):
            self._rows = rows
            self._after: str | None = None
            self._limit: int | None = None
            self._ws_null: bool | None = None
            self.selected = ""

        def select(self, columns: str):
            self.selected = columns
            return self

        def eq(self, *_args):
            return self

        def is_(self, col: str, val: str):
            if col == "workspace_id" and val == "null":
                self._ws_null = True
            return self

        def in_(self, col: str, _vals):
            if col == "workspace_id":
                self._ws_null = False
            return self

        def lte(self, *_args):
            return self

        def gt(self, col: str, val: str):
            if col == "id":
                self._after = val
            return self

        def order(self, *_args, **_kwargs):
            return self

        def limit(self, n: int):
            self._limit = n
            return self

        def execute(self):
            items = self._rows
            if self._ws_null is True:
                items = [r for r in items if r.get("workspace_id") is None]
            elif self._ws_null is False:
                items = [r for r in items if r.get("workspace_id") is not None]
            items = sorted(items, key=lambda r: r["id"])
            if self._after is not None:
                items = [r for r in items if r["id"] > self._after]
            if self._limit is not None:
                items = items[: self._limit]
            else:
                items = items[:1000]  # PostgREST default cap
            return SimpleNamespace(data=items)

    class FakeClient:
        def __init__(self, table_rows: dict[str, list[dict]]):
            self._table_rows = table_rows
            self.queries: list[FakeQuery] = []

        def table(self, name: str):
            q = FakeQuery(self._table_rows[name])
            self.queries.append(q)
            return q

    ann_rows = [{"id": f"ann-{i:04d}", "workspace_id": WS_A} for i in range(1100)]
    receipt_rows = [
        {
            "id": f"rec-{i:04d}",
            "announcement_id": f"ann-{i:04d}",
            "announcement_version": 1,
            "action": "dismissed",
            "acknowledged_at": NOW.isoformat(),
        }
        for i in range(1050)
    ]
    client = FakeClient({"announcements": ann_rows, "announcement_receipts": receipt_rows})
    fetched = repo.list_active_announcement_summaries_for_user(
        client, workspace_ids=[WS_A], now_iso=NOW.isoformat()
    )
    assert len(fetched) == 1100

    receipts = repo.list_my_receipts(client, REVIEWER_ID, [f"ann-{i:04d}" for i in range(50)])
    assert len(receipts) == 1050
    assert any(
        "id" in q.selected.split(",") for q in client.queries if "acknowledged_at" in q.selected
    )


def test_notify_announcement_skips_scheduled_and_sends_active(monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        service.repo,
        "list_active_member_rows",
        lambda _admin, _ws: [{"user_id": REVIEWER_ID}],
    )
    monkeypatch.setattr(
        service.notifications,
        "notify_many",
        lambda user_ids, event_type, data, **kwargs: (
            sent.append({"user_ids": user_ids, "event_type": event_type, **kwargs}) or len(user_ids)
        ),
    )

    future = _row(
        starts_at=(datetime.now(UTC) + timedelta(hours=2)).isoformat(),
        ends_at=(datetime.now(UTC) + timedelta(days=2)).isoformat(),
    )
    assert service._notify_announcement(future, actor_id=OWNER_ID) == 0
    assert sent == []

    active = _row(
        starts_at=(datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        ends_at=(datetime.now(UTC) + timedelta(days=2)).isoformat(),
    )
    assert service._notify_announcement(active, actor_id=OWNER_ID) == 1
    assert len(sent) == 1
    assert sent[0]["dedupe_key"] == f"announcement:{ANN_ID}:1"


def test_scheduled_promotion_does_not_send_notification(fake_memberships, monkeypatch):
    sent: list[dict] = []
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    future_start = (datetime.now(UTC) + timedelta(hours=6)).isoformat()
    future_end = (datetime.now(UTC) + timedelta(days=3)).isoformat()
    monkeypatch.setattr(
        service.repo,
        "get_workspace_announcement",
        lambda _client, _ws, _id: _row(
            level="normal", version=1, starts_at=future_start, ends_at=future_end
        ),
    )
    monkeypatch.setattr(
        service.repo,
        "update_announcement",
        lambda _admin, _id, values, **_kwargs: _row(
            level="important",
            version=values["version"],
            starts_at=future_start,
            ends_at=future_end,
        ),
    )
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_args: [])
    monkeypatch.setattr(
        service.repo,
        "list_active_member_rows",
        lambda _admin, _ws: [{"user_id": REVIEWER_ID}],
    )
    monkeypatch.setattr(
        service.notifications,
        "notify_many",
        lambda *args, **kwargs: sent.append((args, kwargs)) or 1,
    )

    result = service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(level="important", requireReconfirm=False),
    )
    assert result["version"] == 2
    assert result["state"] == "scheduled"
    assert sent == []


def test_scheduled_announcement_hidden_from_non_managers(fake_memberships, monkeypatch):
    future_start = (datetime.now(UTC) + timedelta(hours=4)).isoformat()
    future_end = (datetime.now(UTC) + timedelta(days=3)).isoformat()
    ws_scheduled = _row(workspace_id=WS_A, starts_at=future_start, ends_at=future_end)
    plat_scheduled = _row(workspace_id=None, starts_at=future_start, ends_at=future_end)

    list_calls: list[dict] = []

    def fake_list(_client, _ws, **kwargs):
        list_calls.append(kwargs)
        return [ws_scheduled] if kwargs.get("include_scheduled") else []

    monkeypatch.setattr(service.repo, "list_workspace_announcements", fake_list)
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_args: [])

    # Owner sees scheduled; admin & reviewer do not
    assert len(service.list_workspace_announcements(_user(OWNER_ID), WS_A)["items"]) == 1
    assert list_calls[-1]["include_scheduled"] is True
    assert service.list_workspace_announcements(_user(ADMIN_ID), WS_A)["items"] == []
    assert list_calls[-1]["include_scheduled"] is False
    assert service.list_workspace_announcements(_user(REVIEWER_ID), WS_A)["items"] == []
    assert list_calls[-1]["include_scheduled"] is False

    # Detail route hides scheduled from non-owner
    monkeypatch.setattr(service.repo, "get_workspace_announcement", lambda *_args: ws_scheduled)
    assert service.get_workspace_announcement(_user(OWNER_ID), WS_A, ANN_ID)["id"] == ANN_ID
    for uid in (ADMIN_ID, REVIEWER_ID):
        with pytest.raises(HTTPException) as exc:
            service.get_workspace_announcement(_user(uid), WS_A, ANN_ID)
        assert exc.value.status_code == 404

    # /me/{id} hides scheduled workspace announcement from non-owner
    monkeypatch.setattr(service.repo, "get_visible_announcement", lambda *_args: ws_scheduled)
    assert service.get_my_announcement(_user(OWNER_ID), ANN_ID)["id"] == ANN_ID
    for uid in (ADMIN_ID, REVIEWER_ID, PLATFORM_OWNER_ID):
        with pytest.raises(HTTPException) as exc:
            service.get_my_announcement(_user(uid), ANN_ID)
        assert exc.value.status_code == 404

    # /me/{id} hides scheduled platform announcement from non-platform-owner
    monkeypatch.setattr(service.repo, "get_visible_announcement", lambda *_args: plat_scheduled)
    assert service.get_my_announcement(_user(PLATFORM_OWNER_ID), ANN_ID)["id"] == ANN_ID
    for uid in (OWNER_ID, ADMIN_ID, REVIEWER_ID):
        with pytest.raises(HTTPException) as exc:
            service.get_my_announcement(_user(uid), ANN_ID)
        assert exc.value.status_code == 404


def test_patch_rejects_ends_at_in_the_past(fake_memberships, monkeypatch):
    updated = False
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        service.repo,
        "get_workspace_announcement",
        lambda _client, _ws, _id: _row(
            starts_at=(datetime.now(UTC) - timedelta(hours=2)).isoformat(),
            ends_at=(datetime.now(UTC) + timedelta(days=2)).isoformat(),
        ),
    )

    def fail_if_called(*_args, **_kwargs):
        nonlocal updated
        updated = True
        return _row()

    monkeypatch.setattr(service.repo, "update_announcement", fail_if_called)

    for delta in (timedelta(minutes=-1), timedelta(seconds=0)):
        with pytest.raises(HTTPException) as exc:
            service.update_workspace_announcement(
                _user(OWNER_ID),
                WS_A,
                ANN_ID,
                AnnouncementUpdateInput(endsAt=datetime.now(UTC) + delta),
            )
        assert exc.value.status_code == 422
    assert updated is False


def test_starting_scheduled_announcement_early_notifies_once(fake_memberships, monkeypatch):
    sent: list[dict] = []
    now = datetime.now(UTC)
    future_start = (now + timedelta(days=2)).isoformat()
    earlier_future = now + timedelta(days=1)
    future_end = (now + timedelta(days=5)).isoformat()
    started_row = _row(starts_at=(now - timedelta(minutes=1)).isoformat(), ends_at=future_end)
    state = {"row": _row(starts_at=future_start, ends_at=future_end)}

    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(service.repo, "get_workspace_announcement", lambda *_args: state["row"])
    monkeypatch.setattr(service.repo, "get_platform_announcement", lambda *_args: state["row"])
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_args: [])
    monkeypatch.setattr(
        service.repo,
        "list_active_member_rows",
        lambda _admin, _ws: [{"user_id": REVIEWER_ID}],
    )
    monkeypatch.setattr(
        service.repo,
        "list_platform_recipient_ids",
        lambda _admin, **_kwargs: [REVIEWER_ID],
    )
    monkeypatch.setattr(
        service.notifications,
        "notify_many",
        lambda user_ids, event_type, data, **kwargs: (
            sent.append({"user_ids": user_ids, "event_type": event_type, **kwargs}) or len(user_ids)
        ),
    )

    def fake_update(_admin, _id, values, **_kwargs):
        state["row"] = {**state["row"], **values}
        return state["row"]

    monkeypatch.setattr(service.repo, "update_announcement", fake_update)

    # Clearing startsAt to null leaves it scheduled -> no bell
    service.update_workspace_announcement(
        _user(OWNER_ID), WS_A, ANN_ID, AnnouncementUpdateInput(startsAt=None)
    )
    assert sent == []

    # Moving startsAt earlier but still in the future -> no bell
    service.update_workspace_announcement(
        _user(OWNER_ID), WS_A, ANN_ID, AnnouncementUpdateInput(startsAt=earlier_future)
    )
    assert sent == []

    # Moving startsAt to now/past without requireReconfirm -> exactly one bell
    service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(startsAt=now - timedelta(minutes=1), requireReconfirm=False),
    )
    assert len(sent) == 1
    assert sent[0]["dedupe_key"] == f"announcement:{ANN_ID}:1"

    # A later edit without requireReconfirm while already active -> no second bell
    state["row"] = started_row
    service.update_workspace_announcement(
        _user(OWNER_ID), WS_A, ANN_ID, AnnouncementUpdateInput(headline="Tweaked")
    )
    assert len(sent) == 1

    # Same for platform announcement moved from scheduled to active
    state["row"] = _row(workspace_id=None, starts_at=future_start, ends_at=future_end)
    service.update_platform_announcement(
        _user(PLATFORM_OWNER_ID),
        ANN_ID,
        AnnouncementUpdateInput(startsAt=now - timedelta(minutes=1), requireReconfirm=False),
    )
    assert len(sent) == 2
    assert sent[1]["event_type"] == "app.announcement"
    assert sent[1]["dedupe_key"] == f"announcement:{ANN_ID}:1"


def test_thai_and_emoji_allowed_while_bidi_and_zero_width_rejected():
    valid = AnnouncementCreateInput(
        level="normal",
        headline="ประกาศสำคัญ: อัปเดตระบบ 🔧✅",
        details="ขอแจ้งปิดปรับปรุงชั่วคราว วันที่ 30 ธันวาคม 🎉\nขอบคุณครับ",
        linkUrl="https://status.example.com/update",
        startsAt=NOW,
        endsAt=NOW + timedelta(days=3),
    )
    assert "ประกาศสำคัญ" in valid.headline
    assert "🔧✅" in valid.headline
    assert "🎉" in valid.details

    # Joined emoji using U+200D between two emoji are allowed in headline, details, and author name
    for joined in ("👩‍💻", "👩🏽‍💻", "🏳️‍🌈", "👨‍👩‍👧‍👦", "❤️‍🔥"):
        item = AnnouncementCreateInput(
            level="normal",
            headline=f"Team update {joined}",
            details=f"Thanks {joined}",
            startsAt=NOW,
            endsAt=NOW + timedelta(days=2),
        )
        assert joined in item.headline
        assert joined in item.details
        assert service.sanitize_workspace_author_name(f"Alex {joined}") == f"Alex {joined}"

    # Stray U+200D not joining two emoji stays rejected
    for stray in ("a\u200db", "👩\u200da", "a\u200d💻", "\u200d💻", "👩\u200d", "👩\u200d\u200d💻"):
        with pytest.raises(ValidationError):
            AnnouncementCreateInput(level="normal", headline=stray, endsAt=NOW + timedelta(days=1))
        assert service.sanitize_workspace_author_name(stray) == "Workspace owner"

    # Link URLs still reject all U+200D, even between two emoji
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline="Valid headline",
            linkUrl="https://example.com/👩‍💻",
            endsAt=NOW + timedelta(days=1),
        )

    bad_chars = [
        "\u061c",
        "\u200b",
        "\u200c",
        "\u200d",
        "\u200e",
        "\u200f",
        "\u202e",
        "\u2066",
        "\u2069",
        "\u2060",
        "\ufeff",
    ]
    for ch in bad_chars:
        with pytest.raises(ValidationError):
            AnnouncementCreateInput(
                level="normal",
                headline=f"Hello{ch}world",
                endsAt=NOW + timedelta(days=1),
            )
        with pytest.raises(ValidationError):
            AnnouncementCreateInput(
                level="normal",
                headline="Valid headline",
                details=f"Bad{ch}details",
                endsAt=NOW + timedelta(days=1),
            )
        with pytest.raises(ValidationError):
            AnnouncementCreateInput(
                level="normal",
                headline="Valid headline",
                linkUrl=f"https://example.com/{ch}path",
                endsAt=NOW + timedelta(days=1),
            )


@pytest.mark.parametrize(
    ("raw_name", "expected"),
    [
        ("Alex Morgan", "Alex Morgan"),
        ("สมชาย ใจดี", "สมชาย ใจดี"),
        ("Alex, platform owner", "Alex"),
        ("Alex Morgan platform owner", "Workspace owner"),
        ("Ｐｌａｔｆｏｒｍ-Ｏｗｎｅｒ", "Workspace owner"),
        ("Z.e.n.t.r.a", "Workspace owner"),
        ("System Administrator", "Workspace owner"),
        ("Alex\u202eMorgan", "Workspace owner"),
        ("Alex\u200bMorgan", "Workspace owner"),
        ("Аlex Morgan", "Workspace owner"),  # Cyrillic А + Latin
        ("Plаtform", "Workspace owner"),  # Cyrillic а + Latin
        ("Αlex Morgan", "Workspace owner"),  # Greek Α + Latin
        ("Alex，owner", "Workspace owner"),  # fullwidth comma
        ("Alex،owner", "Workspace owner"),  # Arabic comma
        ("Alex,, Jr", "Workspace owner"),
        (", Alex", "Workspace owner"),
        ("Alex, team, lead", "Workspace owner"),
        ("Иван Петров", "Иван Петров"),  # pure Cyrillic allowed
        ("Νίκος", "Νίκος"),  # pure Greek allowed
        ("สมชาย Alex", "สมชาย Alex"),  # Thai + Latin allowed
    ],
)
def test_workspace_author_name_guard_and_bell_wording(raw_name: str, expected: str):
    assert service.sanitize_workspace_author_name(raw_name) == expected
    ws_title = service.format_bell_title(
        scope="workspace", level="important", actor_name=raw_name, headline="Heads up"
    )
    assert ws_title == f"Important announcement from {expected}: Heads up"


@pytest.mark.parametrize(
    ("raw_name", "expected_title"),
    [
        ("Maya Chen", "Important announcement from Maya Chen, platform owner: Maintenance"),
        ("Μaya Chen", "Important announcement from the platform owner: Maintenance"),
        ("Mаya Chen", "Important announcement from the platform owner: Maintenance"),
        ("Maya, security", "Important announcement from the platform owner: Maintenance"),
        ("Maya，security", "Important announcement from the platform owner: Maintenance"),
        ("Platform owner", "Important announcement from the platform owner: Maintenance"),
        ("Maya 👩‍💻", "Important announcement from Maya 👩‍💻, platform owner: Maintenance"),
    ],
)
def test_platform_author_name_guard_and_bell_wording(raw_name: str, expected_title: str):
    title = service.format_bell_title(
        scope="platform", level="important", actor_name=raw_name, headline="Maintenance"
    )
    assert title == expected_title


def test_present_announcement_sanitizes_stored_mixed_script_author():
    ws_presented = service.present_announcement(
        _row(workspace_id=WS_A, created_by_name="Аlex Morgan"), None, NOW
    )
    assert ws_presented["createdByName"] == "Workspace owner"

    plat_presented = service.present_announcement(
        _row(workspace_id=None, created_by_name="Maya, ops"), None, NOW
    )
    assert plat_presented["createdByName"] == "Platform owner"


def test_workspace_announcement_channel_ids_validation_and_persistence(
    fake_memberships, monkeypatch
):
    ch_1 = str(uuid4())
    ch_2 = str(uuid4())
    ch_other = str(uuid4())
    captured_insert: dict = {}
    captured_update: dict = {}

    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(service.repo, "get_profile_display_name", lambda *_a: "Alex Morgan")
    monkeypatch.setattr(
        service.repo,
        "list_active_workspace_channel_ids",
        lambda _admin, ws_id, ids: {cid for cid in ids if cid in {ch_1, ch_2} and ws_id == WS_A},
    )
    monkeypatch.setattr(
        service.repo,
        "insert_announcement",
        lambda _admin, values: captured_insert.update(values) or {**_row(), **values, "id": ANN_ID},
    )
    monkeypatch.setattr(
        service.repo,
        "get_workspace_announcement",
        lambda _admin, _ws, _id: _row(channel_ids=[ch_1]),
    )
    monkeypatch.setattr(
        service.repo,
        "update_announcement",
        lambda _admin, _id, values, **_kw: (
            captured_update.update(values) or {**_row(channel_ids=[ch_1]), **values}
        ),
    )
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_a: [])
    monkeypatch.setattr(service, "_notify_announcement", lambda *_a, **_kw: 0)

    # Deduplicates channelIds and stores them on create
    created = service.create_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        AnnouncementCreateInput(
            level="normal",
            headline="With channels",
            endsAt=datetime.now(UTC) + timedelta(days=2),
            channelIds=[ch_1, ch_1, ch_2],
        ),
    )
    assert captured_insert["channel_ids"] == [ch_1, ch_2]
    assert created["channelIds"] == [ch_1, ch_2]

    # Rejects inactive/paused/broken/foreign channel ID
    with pytest.raises(HTTPException) as bad_ch:
        service.create_workspace_announcement(
            _user(OWNER_ID),
            WS_A,
            AnnouncementCreateInput(
                level="normal",
                headline="Bad channel",
                endsAt=datetime.now(UTC) + timedelta(days=2),
                channelIds=[ch_1, ch_other],
            ),
        )
    assert bad_ch.value.status_code == 422

    # Rejects non-empty channelIds on platform announcements
    monkeypatch.setattr(service.platform_setup, "is_platform_owner", lambda uid: True)
    with pytest.raises(HTTPException) as plat_ch:
        service.create_platform_announcement(
            _user(PLATFORM_OWNER_ID),
            AnnouncementCreateInput(
                level="normal",
                headline="Platform with channel",
                endsAt=datetime.now(UTC) + timedelta(days=2),
                channelIds=[ch_1],
            ),
        )
    assert plat_ch.value.status_code == 422

    # Update omitting channelIds does not touch or re-validate existing channel_ids
    service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(headline="Only headline changed"),
    )
    assert "channel_ids" not in captured_update

    # Update explicitly passing channelIds validates and updates it
    updated = service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(channelIds=[ch_2]),
    )
    assert captured_update["channel_ids"] == [ch_2]
    assert updated["channelIds"] == [ch_2]

    # Rejects > 10 channelIds at schema validation time
    with pytest.raises(ValidationError):
        AnnouncementCreateInput(
            level="normal",
            headline="Too many",
            endsAt=datetime.now(UTC) + timedelta(days=2),
            channelIds=[str(uuid4()) for _ in range(11)],
        )


def test_platform_bell_title_keeps_approved_wording():
    title = service.format_bell_title(
        scope="platform", level="important", actor_name="Maya Chen", headline="Maintenance"
    )
    assert title == "Important announcement from Maya Chen, platform owner: Maintenance"


def test_author_name_falls_back_when_matching_email_local_part(fake_memberships, monkeypatch):
    captured: dict = {}
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(service.repo, "get_profile_display_name", lambda _admin, _uid: "alex.m")
    monkeypatch.setattr(
        service.repo,
        "insert_announcement",
        lambda _admin, values: captured.update(values) or {**_row(), **values, "id": ANN_ID},
    )
    monkeypatch.setattr(service, "_notify_announcement", lambda *_args, **_kwargs: 0)

    ws_user = AuthenticatedUser(
        id=OWNER_ID,
        email="Alex.M@company.example",
        name="alex.m",
        access_token="token",
        supabase=object(),
    )
    service.create_workspace_announcement(
        ws_user,
        WS_A,
        AnnouncementCreateInput(
            level="normal", headline="Notice", endsAt=datetime.now(UTC) + timedelta(days=2)
        ),
    )
    assert captured["created_by_name"] == "Workspace owner"

    plat_user = AuthenticatedUser(
        id=PLATFORM_OWNER_ID,
        email="Alex.M@company.example",
        name="alex.m",
        access_token="token",
        supabase=object(),
    )
    service.create_platform_announcement(
        plat_user,
        AnnouncementCreateInput(
            level="normal", headline="Server notice", endsAt=datetime.now(UTC) + timedelta(days=2)
        ),
    )
    assert captured["created_by_name"] == "Platform owner"


def test_edit_updates_author_only_when_content_or_version_changes(fake_memberships, monkeypatch):
    captured_updates: list[dict] = []
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(service.repo, "get_profile_display_name", lambda _admin, _uid: "New Owner")
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_args: [])
    monkeypatch.setattr(service, "_notify_announcement", lambda *_args, **_kwargs: 0)
    old_id = str(uuid4())
    existing = _row(
        created_by=old_id,
        created_by_name="Old Owner",
        starts_at=(datetime.now(UTC) - timedelta(hours=1)).isoformat(),
        ends_at=(datetime.now(UTC) + timedelta(days=2)).isoformat(),
    )
    monkeypatch.setattr(service.repo, "get_workspace_announcement", lambda *_args: existing)

    def fake_update(_admin, _id, values, **_kwargs):
        captured_updates.append(dict(values))
        return {**existing, **values}

    monkeypatch.setattr(service.repo, "update_announcement", fake_update)

    # EndsAt-only edit keeps original author
    service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(endsAt=datetime.now(UTC) + timedelta(days=4)),
    )
    assert "created_by" not in captured_updates[-1]
    assert "created_by_name" not in captured_updates[-1]

    # Content edit reassigns author to editor
    service.update_workspace_announcement(
        _user(OWNER_ID),
        WS_A,
        ANN_ID,
        AnnouncementUpdateInput(headline="New headline"),
    )
    assert captured_updates[-1]["created_by"] == OWNER_ID
    assert captured_updates[-1]["created_by_name"] == "New Owner"


def test_hourly_write_limit_applies_per_workspace_and_platform(fake_memberships, monkeypatch):
    monkeypatch.setattr(service, "get_admin_client", lambda: object())
    monkeypatch.setattr(service.repo, "get_profile_display_name", lambda _admin, _uid: "Alex")
    monkeypatch.setattr(
        service.repo,
        "insert_announcement",
        lambda _admin, values: {**_row(), **values, "id": str(uuid4())},
    )
    monkeypatch.setattr(service, "_notify_announcement", lambda *_args, **_kwargs: 0)

    payload = AnnouncementCreateInput(
        level="normal", headline="Note", endsAt=datetime.now(UTC) + timedelta(days=2)
    )
    for _ in range(20):
        service.create_workspace_announcement(_user(OWNER_ID), WS_A, payload)

    with pytest.raises(CodedError) as exc:
        service.create_workspace_announcement(_user(OWNER_ID), WS_A, payload)
    assert exc.value.status_code == 429
    assert exc.value.headers and "Retry-After" in exc.value.headers

    # Platform scope has its own independent bucket
    created = service.create_platform_announcement(_user(PLATFORM_OWNER_ID), payload)
    assert created["scope"] == "platform"


def test_current_announcements_reads_summaries_first_and_caps_full_rows(
    fake_memberships, monkeypatch
):
    now = datetime.now(UTC)
    summaries = [
        {
            "id": f"ann-{i:03d}",
            "workspace_id": WS_A if i > 0 else None,
            "level": "important" if i == 0 else "normal",
            "starts_at": (now - timedelta(minutes=i)).isoformat(),
        }
        for i in range(60)
    ]
    fetched_ids: list[str] = []
    monkeypatch.setattr(service.repo, "list_user_active_workspace_ids", lambda *_args: [WS_A])
    monkeypatch.setattr(
        service.repo,
        "list_active_announcement_summaries_for_user",
        lambda *_args, **_kwargs: summaries,
    )

    def fake_by_ids(_client, ids: list[str]):
        fetched_ids.extend(ids)
        return [
            _row(
                id=aid,
                workspace_id=None if aid == "ann-000" else WS_A,
                level="important" if aid == "ann-000" else "normal",
                starts_at=(now - timedelta(minutes=int(aid.split("-")[1]))).isoformat(),
            )
            for aid in ids
        ]

    monkeypatch.setattr(service.repo, "list_announcements_by_ids", fake_by_ids)
    monkeypatch.setattr(service.repo, "list_my_receipts", lambda *_args: [])

    result = service.list_current_announcements(_user(REVIEWER_ID), limit=10)
    assert len(fetched_ids) == 10
    assert len(result["items"]) == 10
    assert result["items"][0]["id"] == "ann-000"
    assert result["items"][0]["scope"] == "platform"


def test_notification_safe_data_preserves_announcement_id():
    cleaned = notifications._safe_data(
        {
            "announcement_id": ANN_ID,
            "announcement_version": 2,
            "level": "important",
            "title": "Should not be stored in data",
        }
    )
    assert cleaned == {
        "announcement_id": ANN_ID,
        "announcement_version": 2,
        "level": "important",
    }
