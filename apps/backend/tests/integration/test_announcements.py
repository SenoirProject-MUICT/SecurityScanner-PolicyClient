"""Integration tests for KAN-122 (B3) announcements against a throwaway Supabase database."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from tests.integration.test_audit_log import entries as workspace_audit_entries
from tests.integration.test_audit_log import sql
from tests.integration.test_github_app_setup import make_platform_owner

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]


def _now() -> datetime:
    return datetime.now(UTC)


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat()


def _create_ws(actor, workspace: str, **overrides):
    body = {
        "level": "normal",
        "headline": "Planned upgrade",
        "details": "Short maintenance window on Saturday.",
        "endsAt": _iso(_now() + timedelta(days=5)),
        **overrides,
    }
    return actor.post(f"/workspaces/{workspace}/announcements", json=body)


def _create_platform(actor, **overrides):
    body = {
        "level": "normal",
        "headline": "Server update",
        "details": "Zentra updates tonight.",
        "endsAt": _iso(_now() + timedelta(days=5)),
        **overrides,
    }
    return actor.post("/platform/announcements", json=body)


def _promote(team, target, role: str):
    membership = team.admin.membership_in(team.workspace, target)
    resp = team.admin.members("set-role", team.workspace, memberId=membership["id"], role=role)
    assert resp.status_code == 200, resp.text


def _platform_audit(area: str = "announcements") -> list[dict]:
    import json

    return json.loads(
        sql(
            "select coalesce(json_agg(json_build_object("
            "'action', action, 'area', area, 'after', after) order by id), '[]') "
            f"from public.platform_audit_log where area = '{area}';"
        )
    )


def test_workspace_lifecycle_audit_without_text_and_bell_notifications(team, db):
    secret_headline = "SECRET-HEADLINE-991"
    secret_details = "SECRET-DETAILS-992"
    secret_link = "https://intranet.example.com/secret-path-993"

    created_resp = _create_ws(
        team.admin,
        team.workspace,
        level="important",
        headline=secret_headline,
        details=secret_details,
        linkUrl=secret_link,
    )
    assert created_resp.status_code == 201, created_resp.text
    ann = created_resp.json()
    ann_id = ann["id"]
    assert ann["level"] == "important"
    assert ann["version"] == 1
    assert ann["state"] == "active"

    # Bell notification delivered to active members
    notes = db.select("notifications", workspace_id=team.workspace, type="workspace.announcement")
    recipient_ids = {row["user_id"] for row in notes}
    assert team.member.id in recipient_ids

    # Member acknowledges version 1
    ack1 = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1})
    assert ack1.status_code == 200, ack1.text
    assert ack1.json()["alreadyAcknowledged"] is False
    first_at = ack1.json()["acknowledgedAt"]

    # Confirming twice is harmless
    ack2 = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1})
    assert ack2.status_code == 200, ack2.text
    assert ack2.json()["alreadyAcknowledged"] is True
    assert ack2.json()["acknowledgedAt"] == first_at

    # Owner sees names and times
    report = team.admin.get(f"/workspaces/{team.workspace}/announcements/{ann_id}/confirmations")
    assert report.status_code == 200, report.text
    body = report.json()
    assert body["confirmedCount"] == 1
    assert body["confirmed"][0]["userId"] == team.member.id
    assert body["confirmed"][0]["displayName"]
    assert body["confirmed"][0]["acknowledgedAt"]

    # Edit WITHOUT reconfirm keeps confirmation
    edit1 = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"headline": "Updated headline", "requireReconfirm": False},
    )
    assert edit1.status_code == 200, edit1.text
    assert edit1.json()["version"] == 1
    report_after_edit1 = team.admin.get(
        f"/workspaces/{team.workspace}/announcements/{ann_id}/confirmations"
    ).json()
    assert report_after_edit1["confirmedCount"] == 1

    # Edit WITH reconfirm bumps version; old confirmation no longer counts
    edit2 = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"details": "New important detail", "requireReconfirm": True},
    )
    assert edit2.status_code == 200, edit2.text
    assert edit2.json()["version"] == 2

    stale_ack = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1})
    assert stale_ack.status_code == 409, stale_ack.text
    assert stale_ack.json()["code"] == "announcement_version_conflict"

    report_after_v2 = team.admin.get(
        f"/workspaces/{team.workspace}/announcements/{ann_id}/confirmations"
    ).json()
    assert report_after_v2["confirmedCount"] == 0

    # End now keeps history + bell, idempotent on second call
    end1 = team.admin.post(f"/workspaces/{team.workspace}/announcements/{ann_id}/end")
    assert end1.status_code == 200, end1.text
    assert end1.json()["state"] == "ended"
    end2 = team.admin.post(f"/workspaces/{team.workspace}/announcements/{ann_id}/end")
    assert end2.status_code == 200, end2.text

    listed = team.member.get(f"/workspaces/{team.workspace}/announcements").json()["items"]
    assert any(item["id"] == ann_id and item["state"] == "ended" for item in listed)

    # Not in /me/announcements once ended, and cannot be acknowledged
    current = team.member.get("/me/announcements", params={"workspaceId": team.workspace}).json()[
        "items"
    ]
    assert all(item["id"] != ann_id for item in current)
    ended_ack = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 2})
    assert ended_ack.status_code == 409

    # Still readable by direct lookup (e.g. from the bell)
    direct = team.member.get(f"/me/announcements/{ann_id}")
    assert direct.status_code == 200
    assert direct.json()["state"] == "ended"

    # Delete removes row, receipts, and bell notifications
    deleted = team.admin.delete(f"/workspaces/{team.workspace}/announcements/{ann_id}")
    assert deleted.status_code == 204
    assert db.select("announcements", id=ann_id) == []
    assert db.select("announcement_receipts", announcement_id=ann_id) == []
    assert (
        db.select("notifications", workspace_id=team.workspace, type="workspace.announcement") == []
    )

    # Audit log holds all 4 actions with ZERO announcement text
    audit = [
        e
        for e in workspace_audit_entries(team.workspace)
        if e["action"].startswith("announcement.")
    ]
    assert [e["action"] for e in audit] == [
        "announcement.created",
        "announcement.edited",
        "announcement.edited",
        "announcement.ended",
        "announcement.deleted",
    ]
    serialized = str(audit)
    for forbidden in (
        secret_headline,
        secret_details,
        secret_link,
        "Updated headline",
        "New important detail",
    ):
        assert forbidden not in serialized
    assert all(e["target_label"] == "" for e in audit)

    # Audit log API accepts the announcements category and validates the page
    audit_page = team.admin.get(
        f"/workspaces/{team.workspace}/audit-log",
        params={"category": "announcements"},
    )
    assert audit_page.status_code == 200, audit_page.text
    assert [item["action"] for item in audit_page.json()["items"]] == [
        "announcement.deleted",
        "announcement.ended",
        "announcement.edited",
        "announcement.edited",
        "announcement.created",
    ]


def test_promoting_normal_to_important_requires_fresh_confirmation(team):
    created = _create_ws(team.admin, team.workspace, level="normal", headline="Heads up")
    assert created.status_code == 201, created.text
    ann_id = created.json()["id"]

    # Member dismisses the normal announcement (version 1)
    dismiss = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1})
    assert dismiss.status_code == 200, dismiss.text
    assert dismiss.json()["action"] == "dismissed"

    # Owner promotes normal -> important WITHOUT requireReconfirm
    promoted = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"level": "important", "requireReconfirm": False},
    )
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["version"] == 2

    # Member's old dismissal must NOT count as confirmed
    item = team.member.get(f"/me/announcements/{ann_id}").json()
    assert item["needsAcknowledgement"] is True
    assert item["acknowledgedVersion"] is None

    stale = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1})
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "announcement_version_conflict"

    confirmed = team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 2})
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["action"] == "confirmed"
    assert confirmed.json()["alreadyAcknowledged"] is False


def test_only_one_important_at_a_time_per_scope_including_concurrency(team, person):
    owner = person("Platform")
    make_platform_owner(owner)
    start = _now() + timedelta(minutes=1)
    end = start + timedelta(days=2)

    # Two concurrent Important requests in the same workspace: exactly one wins
    def send(_i):
        return _create_ws(
            team.admin,
            team.workspace,
            level="important",
            headline=f"Important {_i}",
            startsAt=_iso(start),
            endsAt=_iso(end),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = sorted(r.status_code for r in pool.map(send, range(2)))
    assert statuses == [201, 409]

    # Platform owner can still create an Important announcement for the EXACT same window
    plat = _create_platform(
        owner,
        level="important",
        headline="Platform important",
        startsAt=_iso(start),
        endsAt=_iso(end),
    )
    assert plat.status_code == 201, plat.text
    try:
        # Workspace can also have multiple Normal announcements at the same time
        n1 = _create_ws(
            team.admin, team.workspace, level="normal", startsAt=_iso(start), endsAt=_iso(end)
        )
        n2 = _create_ws(
            team.admin, team.workspace, level="normal", startsAt=_iso(start), endsAt=_iso(end)
        )
        assert n1.status_code == 201 and n2.status_code == 201
    finally:
        assert owner.delete(f"/platform/announcements/{plat.json()['id']}").status_code == 204


def test_platform_owner_sees_only_numbers_and_cannot_access_workspace(team, person):
    plat_owner = person("Platform")
    make_platform_owner(plat_owner)
    outsider = person("Outsider")
    outsider_ws = outsider.new_workspace("Other")

    # Workspace owner cannot manage platform announcements
    assert _create_platform(team.admin).status_code == 403
    assert team.admin.get("/platform/announcements").status_code == 403

    # Platform owner cannot access workspace announcements if not a member
    assert team.admin.get(f"/workspaces/{outsider_ws}/announcements").status_code == 403
    assert plat_owner.get(f"/workspaces/{team.workspace}/announcements").status_code == 403
    assert _create_ws(plat_owner, team.workspace).status_code == 403

    secret = "PLAT-SECRET-777"
    created = _create_platform(plat_owner, level="important", headline=secret, details="Only meta")
    assert created.status_code == 201, created.text
    ann_id = created.json()["id"]
    try:
        # Members across workspaces see it
        assert any(a["id"] == ann_id for a in team.member.get("/me/announcements").json()["items"])
        assert any(a["id"] == ann_id for a in outsider.get("/me/announcements").json()["items"])

        # Member confirms
        assert (
            team.member.post(
                f"/me/announcements/{ann_id}/acknowledge", json={"version": 1}
            ).status_code
            == 200
        )

        # Platform owner sees ONLY numbers
        report = plat_owner.get(f"/platform/announcements/{ann_id}/confirmations")
        assert report.status_code == 200, report.text
        data = report.json()
        assert set(data.keys()) == {
            "announcementId",
            "version",
            "level",
            "confirmedCount",
            "totalUsers",
        }
        assert data["confirmedCount"] == 1
        assert data["totalUsers"] >= 2
    finally:
        # Delete & verify platform audit log holds no text
        assert plat_owner.delete(f"/platform/announcements/{ann_id}").status_code == 204
    audit = _platform_audit()
    assert any(e["action"] == "announcement.created" for e in audit)
    assert any(e["action"] == "announcement.deleted" for e in audit)
    assert secret not in str(audit)


def test_role_isolation_removed_member_and_direct_db_rights(team, person, anon, db):
    sec_admin = person("SecAdmin")
    code = team.admin.join_code(team.workspace)["code"]
    assert sec_admin.join(code).status_code == 200
    _promote(team, sec_admin, "security_admin")

    outsider = person("Outsider")
    outsider.new_workspace("Elsewhere")

    created = _create_ws(team.admin, team.workspace, level="important")
    assert created.status_code == 201
    ann_id = created.json()["id"]

    # Security admin and reviewer cannot write, edit, end, delete, or view confirmations
    for actor in (sec_admin, team.member):
        assert _create_ws(actor, team.workspace).status_code == 403
        assert (
            actor.patch(
                f"/workspaces/{team.workspace}/announcements/{ann_id}", json={"headline": "No"}
            ).status_code
            == 403
        )
        assert (
            actor.post(f"/workspaces/{team.workspace}/announcements/{ann_id}/end").status_code
            == 403
        )
        assert (
            actor.delete(f"/workspaces/{team.workspace}/announcements/{ann_id}").status_code == 403
        )
        assert (
            actor.get(
                f"/workspaces/{team.workspace}/announcements/{ann_id}/confirmations"
            ).status_code
            == 403
        )

    # Outsider cannot read or acknowledge workspace announcement
    assert outsider.get(f"/workspaces/{team.workspace}/announcements").status_code == 403
    assert (
        outsider.get("/me/announcements", params={"workspaceId": team.workspace}).status_code == 403
    )
    assert outsider.get(f"/me/announcements/{ann_id}").status_code == 404
    assert (
        outsider.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1}).status_code
        == 404
    )
    assert outsider.rest.select("announcements", workspace_id=team.workspace) == []

    # Member acknowledges, then check receipt RLS (only own row)
    assert (
        team.member.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 1}).status_code
        == 200
    )
    assert len(team.member.rest.select("announcement_receipts", announcement_id=ann_id)) == 1
    assert sec_admin.rest.select("announcement_receipts", announcement_id=ann_id) == []

    # Removed/disabled member loses all access immediately
    membership = team.admin.membership_in(team.workspace, team.member)
    assert (
        team.admin.members(
            "set-status", team.workspace, memberId=membership["id"], status="disabled"
        ).status_code
        == 200
    )
    assert team.member.get(f"/workspaces/{team.workspace}/announcements").status_code == 403
    assert team.member.get(f"/me/announcements/{ann_id}").status_code == 404
    assert team.member.rest.select("announcements", workspace_id=team.workspace) == []
    assert team.member.rest.select("announcement_receipts", announcement_id=ann_id) == []

    # Direct writes are refused for anon and authenticated
    assert anon.http.get("announcements").status_code in (401, 403)
    assert (
        sec_admin.rest.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "Bypass",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "X",
            },
        ).status_code
        == 403
    )
    assert (
        sec_admin.rest.update("announcements", {"headline": "Bypass"}, id=ann_id).status_code == 403
    )
    assert sec_admin.rest.delete("announcements", id=ann_id).status_code == 403
    assert (
        sec_admin.rest.insert(
            "announcement_receipts",
            {
                "announcement_id": ann_id,
                "announcement_version": 1,
                "user_id": sec_admin.id,
                "action": "confirmed",
            },
        ).status_code
        == 403
    )
    assert (
        sec_admin.rest.rpc(
            "acknowledge_announcement",
            {"p_announcement_id": ann_id, "p_user_id": sec_admin.id, "p_expected_version": 1},
        ).status_code
        == 403
    )
    assert (
        sec_admin.rest.rpc(
            "count_announcement_recipients", {"p_workspace_id": team.workspace}
        ).status_code
        == 403
    )
    assert sec_admin.rest.rpc("list_platform_announcement_recipient_ids", {}).status_code == 403
    assert (
        sec_admin.rest.rpc(
            "delete_announcement_notifications",
            {"p_announcement_id": ann_id, "p_workspace_id": team.workspace},
        ).status_code
        == 403
    )

    # DB constraints refuse http:// and credentials and >14d Important
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "Bad link",
                "link_url": "http://example.com",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "X",
            },
        ).status_code
        == 400
    )
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "Bad creds",
                "link_url": "https://user:pass@example.com",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "X",
            },
        ).status_code
        == 400
    )
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "important",
                "headline": "Too long",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=15)),
                "created_by_name": "X",
            },
        ).status_code
        == 400
    )


def test_scheduled_announcement_follows_the_clock(team, person, db):
    sec_admin = person("SecAdmin")
    code = team.admin.join_code(team.workspace)["code"]
    assert sec_admin.join(code).status_code == 200
    _promote(team, sec_admin, "security_admin")

    plat_owner = person("Platform")
    make_platform_owner(plat_owner)

    future_start = _now() + timedelta(days=2)
    future_end = future_start + timedelta(days=3)

    # 1. Scheduled workspace announcement: no bell yet, hidden from non-owners
    created = _create_ws(
        team.admin,
        team.workspace,
        level="normal",
        headline="Future secret notice",
        startsAt=_iso(future_start),
        endsAt=_iso(future_end),
    )
    assert created.status_code == 201, created.text
    ann_id = created.json()["id"]
    assert created.json()["state"] == "scheduled"
    assert (
        db.select("notifications", workspace_id=team.workspace, type="workspace.announcement") == []
    )

    # Promoting a scheduled announcement bumps version and still sends no bell notification
    promoted = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"level": "important", "requireReconfirm": False},
    )
    assert promoted.status_code == 200, promoted.text
    assert promoted.json()["version"] == 2
    assert (
        db.select("notifications", workspace_id=team.workspace, type="workspace.announcement") == []
    )

    # Workspace owner CAN see it everywhere, but cannot acknowledge before it starts (409)
    assert any(
        item["id"] == ann_id
        for item in team.admin.get(f"/workspaces/{team.workspace}/announcements").json()["items"]
    )
    assert team.admin.get(f"/workspaces/{team.workspace}/announcements/{ann_id}").status_code == 200
    assert team.admin.get(f"/me/announcements/{ann_id}").status_code == 200
    assert len(team.admin.rest.select("announcements", id=ann_id)) == 1
    assert (
        team.admin.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 2}).status_code
        == 409
    )

    # Security admin and reviewer MUST NOT see it via API, /me, acknowledge, or RLS
    for actor in (sec_admin, team.member):
        ws_items = actor.get(f"/workspaces/{team.workspace}/announcements").json()["items"]
        assert all(item["id"] != ann_id for item in ws_items)
        assert actor.get(f"/workspaces/{team.workspace}/announcements/{ann_id}").status_code == 404
        assert actor.get(f"/me/announcements/{ann_id}").status_code == 404
        assert actor.rest.select("announcements", id=ann_id) == []
        current = actor.get("/me/announcements", params={"workspaceId": team.workspace}).json()[
            "items"
        ]
        assert all(item["id"] != ann_id for item in current)
        assert (
            actor.post(f"/me/announcements/{ann_id}/acknowledge", json={"version": 2}).status_code
            == 404
        )

    # 2. Scheduled platform announcement: no bell yet, hidden from non-platform-owners
    plat = _create_platform(
        plat_owner,
        level="normal",
        headline="Future platform notice",
        startsAt=_iso(future_start),
        endsAt=_iso(future_end),
    )
    assert plat.status_code == 201, plat.text
    plat_id = plat.json()["id"]
    try:
        assert db.select("notifications", type="app.announcement") == []
        assert any(
            item["id"] == plat_id
            for item in plat_owner.get("/platform/announcements").json()["items"]
        )
        assert plat_owner.get(f"/me/announcements/{plat_id}").status_code == 200
        assert len(plat_owner.rest.select("announcements", id=plat_id)) == 1
        assert (
            plat_owner.post(
                f"/me/announcements/{plat_id}/acknowledge", json={"version": 1}
            ).status_code
            == 409
        )
        for actor in (team.admin, sec_admin, team.member):
            assert actor.get(f"/me/announcements/{plat_id}").status_code == 404
            assert actor.rest.select("announcements", id=plat_id) == []
            assert (
                actor.post(
                    f"/me/announcements/{plat_id}/acknowledge", json={"version": 1}
                ).status_code
                == 404
            )
    finally:
        assert plat_owner.delete(f"/platform/announcements/{plat_id}").status_code == 204


def test_patch_rejects_past_ends_at_without_audit_entry(team):
    created = _create_ws(team.admin, team.workspace, level="normal", headline="Running notice")
    assert created.status_code == 201, created.text
    ann_id = created.json()["id"]

    resp = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"endsAt": _iso(_now() - timedelta(minutes=5))},
    )
    assert resp.status_code == 422, resp.text

    still_active = team.admin.get(f"/workspaces/{team.workspace}/announcements/{ann_id}").json()
    assert still_active["state"] == "active"

    audit = [
        e
        for e in workspace_audit_entries(team.workspace)
        if e["action"].startswith("announcement.")
    ]
    assert [e["action"] for e in audit] == ["announcement.created"]


def test_starting_scheduled_announcement_early_sends_one_bell_per_member(team, person, db):
    now = _now()
    created = _create_ws(
        team.admin,
        team.workspace,
        level="normal",
        headline="Scheduled start test",
        startsAt=_iso(now + timedelta(days=2)),
        endsAt=_iso(now + timedelta(days=5)),
    )
    assert created.status_code == 201, created.text
    ann_id = created.json()["id"]
    assert (
        db.select("notifications", workspace_id=team.workspace, type="workspace.announcement") == []
    )

    # Moving startsAt earlier while still in the future sends no bell
    still_future = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"startsAt": _iso(now + timedelta(days=1))},
    )
    assert still_future.status_code == 200, still_future.text
    assert still_future.json()["state"] == "scheduled"
    assert (
        db.select("notifications", workspace_id=team.workspace, type="workspace.announcement") == []
    )

    # Moving startsAt to now (without requireReconfirm) sends exactly one bell per active member
    started = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"startsAt": _iso(now - timedelta(minutes=1)), "requireReconfirm": False},
    )
    assert started.status_code == 200, started.text
    assert started.json()["state"] == "active"
    notes = db.select("notifications", workspace_id=team.workspace, type="workspace.announcement")
    assert {n["user_id"] for n in notes} == {team.admin.id, team.member.id}
    assert len(notes) == 2
    assert {n["dedupe_key"] for n in notes} == {f"announcement:{ann_id}:1"}

    # A later edit without requireReconfirm sends no second bell
    edited = team.admin.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"headline": "Updated active headline", "requireReconfirm": False},
    )
    assert edited.status_code == 200, edited.text
    notes_after = db.select(
        "notifications", workspace_id=team.workspace, type="workspace.announcement"
    )
    assert len(notes_after) == 2

    # Same for a scheduled platform announcement moved to now
    plat_owner = person("Platform")
    make_platform_owner(plat_owner)
    plat = _create_platform(
        plat_owner,
        level="normal",
        headline="Scheduled platform test",
        startsAt=_iso(now + timedelta(days=2)),
        endsAt=_iso(now + timedelta(days=5)),
    )
    assert plat.status_code == 201, plat.text
    plat_id = plat.json()["id"]
    try:
        assert db.select("notifications", type="app.announcement") == []
        plat_started = plat_owner.patch(
            f"/platform/announcements/{plat_id}",
            json={"startsAt": _iso(now - timedelta(minutes=1)), "requireReconfirm": False},
        )
        assert plat_started.status_code == 200, plat_started.text
        assert plat_started.json()["state"] == "active"
        plat_notes = db.select("notifications", type="app.announcement")
        assert team.member.id in {n["user_id"] for n in plat_notes}
        assert {n["dedupe_key"] for n in plat_notes} == {f"announcement:{plat_id}:1"}
    finally:
        assert plat_owner.delete(f"/platform/announcements/{plat_id}").status_code == 204


def test_workspace_cap_of_20_unended_announcements(team, db):
    created_ids = []
    for i in range(20):
        resp = db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": f"Notice {i}",
                "starts_at": _iso(_now() - timedelta(minutes=5)),
                "ends_at": _iso(_now() + timedelta(days=5)),
                "created_by_name": "Alex",
            },
        )
        assert resp.status_code == 201, resp.text
        created_ids.append(resp.json()[0]["id"])

    # 21st hits 409 cap (hourly API limit is not exhausted yet)
    over = _create_ws(team.admin, team.workspace, level="normal", headline="Notice 21")
    assert over.status_code == 409, over.text
    assert over.json()["code"] == "announcement_limit_reached"

    # Ending one frees a slot
    end_resp = team.admin.post(f"/workspaces/{team.workspace}/announcements/{created_ids[0]}/end")
    assert end_resp.status_code == 200, end_resp.text
    ok = _create_ws(team.admin, team.workspace, level="normal", headline="Notice 21 ok")
    assert ok.status_code == 201, ok.text


def test_db_rejects_bidi_and_zero_width_and_accepts_thai_and_emoji(team, db):
    ok = _create_ws(
        team.admin,
        team.workspace,
        level="normal",
        headline="ประกาศสำคัญ 👩‍💻🔧",
        details="ปิดปรับปรุงระบบวันที่ 30 ธันวาคม 🏳️‍🌈🎉",
    )
    assert ok.status_code == 201, ok.text
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "good headline",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "Alex 👩‍💻",
            },
        ).status_code
        == 201
    )
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "bad\u200dheadline",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "Alex",
            },
        ).status_code
        == 400
    )
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "bad\u202eheadline",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "Alex",
            },
        ).status_code
        == 400
    )
    assert (
        db.insert(
            "announcements",
            {
                "workspace_id": team.workspace,
                "level": "normal",
                "headline": "good headline",
                "details": "bad\u200bdetails",
                "starts_at": _iso(_now()),
                "ends_at": _iso(_now() + timedelta(days=1)),
                "created_by_name": "Alex",
            },
        ).status_code
        == 400
    )


def test_workspace_announcement_enqueues_selected_channels_only(team, db):
    ch_selected = db.insert(
        "notification_channels",
        {
            "workspace_id": team.workspace,
            "provider": "slack",
            "label": "selected",
            "webhook_hint": "ab12",
            "status": "active",
            "paused": False,
        },
    )
    assert ch_selected.status_code == 201, ch_selected.text
    selected_id = ch_selected.json()[0]["id"]

    ch_other = db.insert(
        "notification_channels",
        {
            "workspace_id": team.workspace,
            "provider": "discord",
            "label": "unselected",
            "webhook_hint": "cd34",
            "status": "active",
            "paused": False,
        },
    )
    assert ch_other.status_code == 201, ch_other.text
    other_id = ch_other.json()[0]["id"]

    ch_paused = db.insert(
        "notification_channels",
        {
            "workspace_id": team.workspace,
            "provider": "slack",
            "label": "paused",
            "webhook_hint": "ef56",
            "status": "active",
            "paused": True,
        },
    )
    assert ch_paused.status_code == 201, ch_paused.text
    paused_id = ch_paused.json()[0]["id"]

    # Paused channel is rejected at create time
    bad = _create_ws(team.admin, team.workspace, channelIds=[paused_id])
    assert bad.status_code == 422, bad.text

    # Active selected channel is stored and enqueued immediately
    created = _create_ws(team.admin, team.workspace, channelIds=[selected_id])
    assert created.status_code == 201, created.text
    assert created.json()["channelIds"] == [selected_id]
    ann_id = created.json()["id"]

    enqueued = db.rpc("enqueue_channel_deliveries", {"p_limit": 200})
    assert enqueued.is_success, enqueued.text
    deliveries = db.select(
        "notification_channel_deliveries",
        workspace_id=team.workspace,
        event_type="workspace.announcement",
    )
    assert [row["channel_id"] for row in deliveries] == [selected_id]
    assert other_id not in [row["channel_id"] for row in deliveries]
    assert deliveries[0]["is_announcement"] is True
    assert deliveries[0]["payload_data"]["announcement_id"] == ann_id

    # Claiming keeps the delivery active (does not cancel for enabled_events).
    # The shared test database may hold other active channels and queued app announcements.
    # claim_channel_delivery_batch returns channels ordered by id, and announcement batches
    # select the oldest due announcement first, so drain batches until ours is claimed.
    workspace_batch = None
    for _ in range(50):
        claimed = db.rpc("claim_channel_delivery_batch", {"p_lease_seconds": 60})
        assert claimed.is_success, claimed.text
        batch = claimed.json()
        if batch is None:
            break
        if batch["channel"]["id"] != selected_id:
            continue
        if any(
            item["event_type"] == "workspace.announcement"
            and item["payload_data"]["announcement_id"] == ann_id
            for item in batch["items"]
        ):
            workspace_batch = batch
            break

    assert workspace_batch is not None, (
        "expected the selected channel batch containing the workspace announcement delivery"
    )
    assert workspace_batch["channel"]["id"] == selected_id
    workspace_items = [
        item
        for item in workspace_batch["items"]
        if item["event_type"] == "workspace.announcement"
        and item["payload_data"]["announcement_id"] == ann_id
    ]
    assert len(workspace_items) == 1
    assert workspace_items[0]["is_announcement"] is True


def test_rewrite_after_ownership_transfer_updates_author(team, person, db):
    created = _create_ws(team.admin, team.workspace, level="normal", headline="Original notice")
    assert created.status_code == 201, created.text
    ann_id = created.json()["id"]
    assert db.select("announcements", id=ann_id)[0]["created_by"] == team.admin.id

    new_owner = person("Taylor Brooks", email=f"taylor-{uuid4().hex[:12]}@example.com")
    code = team.admin.join_code(team.workspace)["code"]
    assert new_owner.join(code).status_code == 200
    _promote(team, new_owner, "security_admin")
    membership = team.admin.membership_in(team.workspace, new_owner)
    transfer = team.admin.members("transfer-ownership", team.workspace, memberId=membership["id"])
    assert transfer.status_code == 200, transfer.text

    edited = new_owner.patch(
        f"/workspaces/{team.workspace}/announcements/{ann_id}",
        json={"headline": "Updated by new owner"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["createdByName"] == "Taylor Brooks"
    assert db.select("announcements", id=ann_id)[0]["created_by"] == new_owner.id


def test_delete_announcement_notifications_is_scoped_by_workspace(team, person, db):
    other = person("Other")
    other_ws = other.new_workspace("Other Workspace")

    a1 = _create_ws(team.admin, team.workspace, level="normal", headline="WS A notice").json()
    a2 = _create_ws(other, other_ws, level="normal", headline="WS B notice").json()
    assert db.select("notifications", workspace_id=other_ws, type="workspace.announcement")

    # Deleting A's announcement with A's workspace_id must leave B's notifications untouched
    assert (
        team.admin.delete(f"/workspaces/{team.workspace}/announcements/{a1['id']}").status_code
        == 204
    )
    assert (
        db.select("notifications", workspace_id=team.workspace, type="workspace.announcement") == []
    )
    assert db.select("notifications", workspace_id=other_ws, type="workspace.announcement")
    assert other.delete(f"/workspaces/{other_ws}/announcements/{a2['id']}").status_code == 204
