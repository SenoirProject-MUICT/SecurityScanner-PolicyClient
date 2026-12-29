"""In-app notifications: the API, row level security, removal cleanup and retention.

Rows are arranged through the service role (`db`), the way notify() writes them. Every test creates
its own users, so the tests can run in parallel against one database.
"""

import base64
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from policydesk_api.services import notifications as service
from tests.integration.conftest import API


def seed(db, user, title="Pull request needs review", **values) -> dict:
    row = {
        "user_id": user.id,
        "category": "account",
        "type": "account.password_changed",
        "title": title,
        **values,
    }
    response = db.insert("notifications", row)
    assert response.status_code == 201, response.text
    return response.json()[0]


def ago(**delta) -> str:
    return (datetime.now(UTC) - timedelta(**delta)).isoformat()


def ids(response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


# --- reading --------------------------------------------------------------------------------


def test_signed_out_requests_are_401(api):
    for method, path in [
        ("GET", "/me/notifications"),
        ("GET", "/me/notifications/unread-count"),
        ("PATCH", f"/me/notifications/{uuid.uuid4()}"),
        ("POST", "/me/notifications/mark-read"),
        ("POST", "/me/notifications/mark-all-read"),
    ]:
        assert api.request(method, f"{API}{path}").status_code == 401, path


def test_a_user_lists_only_their_own_notifications_newest_first(person, db):
    ada, bob = person("Ada"), person("Bob")
    old = seed(db, ada, "Older", created_at=ago(hours=2))
    new = seed(db, ada, "Newer", created_at=ago(hours=1))
    seed(db, bob, "Bob only")

    response = ada.get("/me/notifications")

    assert ids(response) == [new["id"], old["id"]]
    assert response.json()["nextCursor"] is None
    item = response.json()["items"][0]
    assert item["title"] == "Newer" and item["readAt"] is None
    assert set(item) == {
        "id",
        "category",
        "type",
        "title",
        "body",
        "link",
        "data",
        "workspace",
        "createdAt",
        "readAt",
    }


def test_the_list_pages_with_a_keyset_cursor(person, db):
    ada = person("Ada")
    rows = [seed(db, ada, f"Item {n}", created_at=ago(minutes=n)) for n in range(5)]
    expected = [row["id"] for row in rows]

    first = ada.get("/me/notifications", params={"limit": 2}).json()
    second = ada.get("/me/notifications", params={"limit": 2, "cursor": first["nextCursor"]}).json()
    third = ada.get("/me/notifications", params={"limit": 2, "cursor": second["nextCursor"]}).json()

    got = [i["id"] for page in (first, second, third) for i in page["items"]]
    assert got == expected
    assert first["nextCursor"] and second["nextCursor"] and third["nextCursor"] is None


def test_rows_with_the_same_timestamp_are_not_skipped_or_repeated(person, db):
    ada = person("Ada")
    stamp = ago(minutes=5)
    for n in range(3):
        seed(db, ada, f"Same {n}", created_at=stamp)

    first = ada.get("/me/notifications", params={"limit": 2}).json()
    second = ada.get("/me/notifications", params={"limit": 2, "cursor": first["nextCursor"]}).json()

    got = [i["id"] for i in first["items"] + second["items"]]
    assert len(got) == 3 and len(set(got)) == 3


def test_bad_paging_input_is_422_not_a_server_error(person):
    ada = person("Ada")
    assert ada.get("/me/notifications", params={"limit": 51}).status_code == 422
    assert ada.get("/me/notifications", params={"limit": 0}).status_code == 422
    assert ada.get("/me/notifications", params={"cursor": "not-a-cursor"}).status_code == 422
    forged = base64.urlsafe_b64encode(b"x|y) or (user_id.neq.0").decode()
    assert ada.get("/me/notifications", params={"cursor": forged}).status_code == 422
    assert ada.get("/me/notifications", params={"category": "secrets"}).status_code == 422
    assert ada.get("/me/notifications", params={"workspaceId": "nope"}).status_code == 422


def test_filters_by_unread_category_and_workspace(person, db):
    ada = person("Ada")
    workspace = ada.new_workspace("Acme")
    other = ada.new_workspace("Beta")
    read = seed(db, ada, "Read", read_at=ago(minutes=1))
    unread = seed(db, ada, "Unread")
    in_acme = seed(
        db,
        ada,
        "In Acme",
        category="workspace",
        type="workspace.member_joined",
        workspace_id=workspace,
    )
    in_beta = seed(
        db,
        ada,
        "In Beta",
        category="workspace",
        type="workspace.member_joined",
        workspace_id=other,
    )

    assert read["id"] not in ids(ada.get("/me/notifications", params={"unread": True}))
    assert set(ids(ada.get("/me/notifications", params={"category": "workspace"}))) == {
        in_acme["id"],
        in_beta["id"],
    }
    assert ids(ada.get("/me/notifications", params={"workspaceId": workspace})) == [in_acme["id"]]
    assert unread["id"] in ids(ada.get("/me/notifications", params={"unread": True}))


def test_the_workspace_name_is_joined_live(person, db):
    ada = person("Ada")
    workspace = ada.new_workspace("Acme")
    seed(
        db,
        ada,
        "Joined",
        category="workspace",
        type="workspace.member_joined",
        workspace_id=workspace,
    )

    first = ada.get("/me/notifications").json()["items"][0]
    assert first["workspace"] == {"id": workspace, "name": "Acme"}
    ada.members("update-workspace", workspace, name="Acme Security")
    assert ada.get("/me/notifications").json()["items"][0]["workspace"]["name"] == "Acme Security"


def test_no_leak_across_workspaces_or_users(person, db):
    ada, bob = person("Ada"), person("Bob")
    ada_workspace = ada.new_workspace("Ada Co")
    bob_workspace = bob.new_workspace("Bob Co")
    mine = seed(
        db,
        ada,
        "Mine",
        category="workspace",
        type="workspace.member_joined",
        workspace_id=ada_workspace,
    )
    theirs = seed(
        db,
        bob,
        "Theirs",
        category="workspace",
        type="workspace.member_joined",
        workspace_id=bob_workspace,
    )

    assert ids(ada.get("/me/notifications")) == [mine["id"]]
    # Asking for another workspace's notifications returns nothing, not an error that confirms it.
    assert ids(ada.get("/me/notifications", params={"workspaceId": bob_workspace})) == []
    assert ada.get("/me/notifications/unread-count").json()["count"] == 1
    assert theirs["id"] not in ids(ada.get("/me/notifications"))


# --- unread count ---------------------------------------------------------------------------


def test_unread_count_counts_only_own_unread_and_reports_the_newest_time(person, db):
    ada, bob = person("Ada"), person("Bob")
    assert ada.get("/me/notifications/unread-count").json() == {"count": 0, "newestAt": None}
    seed(db, ada, "One", created_at=ago(hours=3))
    newest = seed(db, ada, "Two", created_at=ago(hours=1))
    seed(db, ada, "Read", created_at=ago(hours=2), read_at=ago(hours=1))
    seed(db, bob, "Bob")

    body = ada.get("/me/notifications/unread-count").json()

    assert body["count"] == 2
    assert datetime.fromisoformat(body["newestAt"]) == datetime.fromisoformat(newest["created_at"])


# --- marking read ---------------------------------------------------------------------------


def test_patch_marks_one_read_and_unread(person, db):
    ada = person("Ada")
    row = seed(db, ada)

    read = ada.patch(f"/me/notifications/{row['id']}", json={"read": True})
    assert read.status_code == 200 and read.json()["readAt"]
    assert ada.get("/me/notifications/unread-count").json()["count"] == 0

    unread = ada.patch(f"/me/notifications/{row['id']}", json={"read": False})
    assert unread.status_code == 200 and unread.json()["readAt"] is None


def test_another_users_id_is_404_and_the_row_is_unchanged(person, db):
    ada, bob = person("Ada"), person("Bob")
    row = seed(db, bob)

    response = ada.patch(f"/me/notifications/{row['id']}", json={"read": True})

    assert response.status_code == 404
    assert (
        response.json()
        == ada.patch(f"/me/notifications/{uuid.uuid4()}", json={"read": True}).json()
    )
    assert db.select("notifications", id=row["id"])[0]["read_at"] is None
    assert ada.patch("/me/notifications/not-a-uuid", json={"read": True}).status_code == 422


def test_mark_read_in_bulk_ignores_ids_that_are_not_the_users(person, db):
    ada, bob = person("Ada"), person("Bob")
    mine, also_mine, theirs = seed(db, ada), seed(db, ada), seed(db, bob)

    response = ada.post(
        "/me/notifications/mark-read",
        json={"ids": [mine["id"], also_mine["id"], theirs["id"]], "read": True},
    )

    assert response.status_code == 200 and response.json() == {"updated": 2}
    assert db.select("notifications", id=theirs["id"])[0]["read_at"] is None
    assert (
        ada.post("/me/notifications/mark-read", json={"ids": [], "read": True}).status_code == 422
    )
    too_many = [str(uuid.uuid4()) for _ in range(101)]
    assert (
        ada.post("/me/notifications/mark-read", json={"ids": too_many, "read": True}).status_code
        == 422
    )


def test_mark_all_read_stops_at_the_watermark_and_never_touches_other_users(person, db):
    ada, bob = person("Ada"), person("Bob")
    before = seed(db, ada, "Before", created_at=ago(hours=2))
    after = seed(db, ada, "After", created_at=ago(minutes=1))
    theirs = seed(db, bob, "Bob")

    response = ada.post("/me/notifications/mark-all-read", json={"upTo": ago(hours=1)})

    assert response.status_code == 200 and response.json() == {"updated": 1}
    assert db.select("notifications", id=before["id"])[0]["read_at"]
    assert db.select("notifications", id=after["id"])[0]["read_at"] is None
    assert db.select("notifications", id=theirs["id"])[0]["read_at"] is None
    # Marking again changes nothing: only unread rows count.
    assert ada.post("/me/notifications/mark-all-read", json={"upTo": ago(hours=1)}).json() == {
        "updated": 0
    }


def test_mark_all_read_can_be_limited_to_a_category_or_workspace(person, db):
    ada = person("Ada")
    workspace = ada.new_workspace("Acme")
    app_row = seed(db, ada, category="app", type="app.update_available")
    in_workspace = seed(
        db, ada, category="workspace", type="workspace.member_joined", workspace_id=workspace
    )
    now = (datetime.now(UTC) + timedelta(minutes=1)).isoformat()

    assert ada.post(
        "/me/notifications/mark-all-read", json={"upTo": now, "workspaceId": workspace}
    ).json() == {"updated": 1}
    assert db.select("notifications", id=app_row["id"])[0]["read_at"] is None
    assert ada.post(
        "/me/notifications/mark-all-read", json={"upTo": now, "category": "app"}
    ).json() == {"updated": 1}
    assert db.select("notifications", id=in_workspace["id"])[0]["read_at"]


# --- row level security: what a token holder can do straight against the database ------------


def test_the_database_lets_a_user_read_only_their_own_rows(person, db):
    ada, bob = person("Ada"), person("Bob")
    mine, theirs = seed(db, ada), seed(db, bob)

    visible = [row["id"] for row in ada.rest.select("notifications")]

    assert visible == [mine["id"]] and theirs["id"] not in visible


def test_the_database_lets_a_user_change_only_read_at_on_their_own_rows(person, db, anon):
    ada, bob = person("Ada"), person("Bob")
    mine, theirs = seed(db, ada, "Original"), seed(db, bob, "Original")

    assert (
        ada.rest.update("notifications", {"read_at": ago(minutes=1)}, id=mine["id"]).status_code
        == 200
    )
    assert ada.rest.update("notifications", {"title": "Edited"}, id=mine["id"]).status_code in (
        401,
        403,
    )
    assert ada.rest.update("notifications", {"user_id": bob.id}, id=mine["id"]).status_code in (
        401,
        403,
    )
    assert (
        ada.rest.update("notifications", {"read_at": ago(minutes=1)}, id=theirs["id"]).json() == []
    )
    assert db.select("notifications", id=mine["id"])[0]["title"] == "Original"
    assert db.select("notifications", id=theirs["id"])[0]["read_at"] is None
    assert anon.http.get("notifications", params={"select": "id"}).status_code in (401, 403)


def test_the_database_refuses_inserts_and_deletes_from_users(person, db):
    ada = person("Ada")
    row = seed(db, ada)
    forged = {"user_id": ada.id, "category": "app", "type": "app.update_available", "title": "Fake"}

    assert ada.rest.insert("notifications", forged).status_code in (401, 403)
    assert ada.rest.delete("notifications", id=row["id"]).status_code in (401, 403)
    assert len(db.select("notifications", id=row["id"])) == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"link": "https://evil.example/x"},
        {"link": "//evil.example"},
        {"link": "/\\evil.example"},
        {"link": "javascript:alert(1)"},
        {"type": "not-a-type"},
        {"category": "secret"},
        {"title": ""},
        {"title": "x" * 141},
        {"body": "x" * 281},
    ],
)
def test_the_database_rejects_bad_rows(person, db, bad):
    ada = person("Ada")
    row = {
        "user_id": ada.id,
        "category": "account",
        "type": "account.password_changed",
        "title": "Fine",
        **bad,
    }
    assert db.insert("notifications", row).status_code == 400


# --- notify() ---------------------------------------------------------------------------------


def test_notify_writes_the_catalogue_text_for_the_user(person, db, api):
    ada = person("Ada")

    assert service.notify(ada.id, "account.password_changed", {})

    [item] = ada.get("/me/notifications").json()["items"]
    assert item["title"] == "Your password was changed"
    assert item["category"] == "account" and item["link"].startswith("/")
    assert item["body"] and "wasn" in item["body"]


def test_notify_never_raises_into_the_producer_and_rejects_unknown_types(person, db, api, caplog):
    ada = person("Ada")

    assert service.notify(ada.id, "no.such_type", {}) is False
    assert service.notify("not-a-uuid", "account.password_changed", {}) is False
    assert ada.get("/me/notifications").json()["items"] == []


def test_notify_dedupes_per_user_and_key(person, db, api):
    ada, bob = person("Ada"), person("Bob")
    workspace = ada.new_workspace("Acme")
    assert bob.join(ada.join_code(workspace)["code"]).status_code == 200
    data = {"workspace_id": workspace, "workspace_name": "Acme", "repository": "acme/web"}

    assert service.notify(
        ada.id,
        "workspace.github_sync_failed",
        data,
        workspace_id=workspace,
        dedupe_key="sync:1:2026-12-17",
    )
    assert not service.notify(
        ada.id,
        "workspace.github_sync_failed",
        data,
        workspace_id=workspace,
        dedupe_key="sync:1:2026-12-17",
    )
    assert service.notify(
        bob.id,
        "workspace.github_sync_failed",
        data,
        workspace_id=workspace,
        dedupe_key="sync:1:2026-12-17",
    )

    ada_items = [
        item
        for item in ada.get("/me/notifications").json()["items"]
        if item["type"] == "workspace.github_sync_failed"
    ]
    bob_items = [
        item
        for item in bob.get("/me/notifications").json()["items"]
        if item["type"] == "workspace.github_sync_failed"
    ]
    assert len(ada_items) == 1
    assert len(bob_items) == 1


def test_notify_workspace_goes_to_default_roles_but_not_the_actor(person, db):
    owner, admin, reviewer = person("Owner"), person("Admin"), person("Reviewer")
    workspace = owner.new_workspace("Acme")
    for member in (admin, reviewer):
        assert member.join(owner.join_code(workspace)["code"]).status_code == 200
    admin_row = owner.membership_in(workspace, admin)
    assert (
        owner.members(
            "set-role", workspace, memberId=admin_row["id"], role="security_admin"
        ).status_code
        == 200
    )

    delivery_key = "default-workspace-recipient-test"
    assert (
        service.notify_workspace(
            workspace,
            "workspace.member_joined",
            actor_id=admin.id,
            data={"name": "Nok"},
            dedupe_key=delivery_key,
        )
        == 1
    )
    assert (
        service.notify_workspace(
            workspace,
            "workspace.member_joined",
            actor_id=owner.id,
            data={"name": "Nok"},
            dedupe_key=delivery_key,
        )
        == 0
    )

    assert [row["user_id"] for row in db.select("notifications", dedupe_key=delivery_key)] == [
        owner.id
    ]


# --- removal cleanup --------------------------------------------------------------------------


def test_removing_a_member_deletes_their_notifications_from_that_workspace_only(person, db):
    owner, nok = person("Owner"), person("Nok")
    acme, beta = owner.new_workspace("Acme"), owner.new_workspace("Beta")
    for workspace in (acme, beta):
        assert nok.join(owner.join_code(workspace)["code"]).status_code == 200
    in_acme = seed(
        db, nok, "In Acme", category="workspace", type="workspace.member_joined", workspace_id=acme
    )
    in_beta = seed(
        db, nok, "In Beta", category="workspace", type="workspace.member_joined", workspace_id=beta
    )
    account = seed(db, nok, "Account")
    owners_own = seed(
        db,
        owner,
        "Owner in Acme",
        category="workspace",
        type="workspace.member_joined",
        workspace_id=acme,
    )

    removed = owner.members("remove", acme, memberId=owner.membership_in(acme, nok)["id"])

    assert removed.status_code == 200, removed.text
    left = ids(nok.get("/me/notifications"))
    assert in_acme["id"] not in left
    assert {in_beta["id"], account["id"]} <= set(left)
    assert owners_own["id"] in ids(owner.get("/me/notifications"))
    # The one notice that survives is the one that tells them what happened.
    [notice] = [
        i
        for i in nok.get("/me/notifications").json()["items"]
        if i["type"] == "workspace.you_were_removed"
    ]
    assert notice["title"] == "You were removed from Acme"
    assert notice["workspace"] is None and notice["link"] == "/"


def test_removing_a_disabled_member_still_deletes_their_notifications(person, db):
    owner, nok = person("Owner"), person("Nok")
    acme = owner.new_workspace("Acme")
    assert nok.join(owner.join_code(acme)["code"]).status_code == 200
    in_acme = seed(
        db, nok, "In Acme", category="workspace", type="workspace.member_joined", workspace_id=acme
    )
    member_id = owner.membership_in(acme, nok)["id"]
    disabled = owner.members("set-status", acme, memberId=member_id, status="disabled")
    assert disabled.status_code == 200, disabled.text

    assert owner.members("remove", acme, memberId=member_id).status_code == 200

    assert not db.select("notifications", id=in_acme["id"])
    # A disabled member is not told: they could no longer use the workspace anyway.
    assert not [
        i
        for i in nok.get("/me/notifications").json()["items"]
        if i["type"] == "workspace.you_were_removed"
    ]


def test_leaving_a_workspace_deletes_your_notifications_from_it(person, db):
    owner, nok = person("Owner"), person("Nok")
    acme = owner.new_workspace("Acme")
    assert nok.join(owner.join_code(acme)["code"]).status_code == 200
    in_acme = seed(
        db, nok, "In Acme", category="workspace", type="workspace.member_joined", workspace_id=acme
    )

    assert nok.members("leave-workspace", acme).status_code == 200

    assert in_acme["id"] not in ids(nok.get("/me/notifications"))


def test_purge_for_removed_member_leaves_other_users_alone(person, db, api):
    owner, nok = person("Owner"), person("Nok")
    acme = owner.new_workspace("Acme")
    mine = seed(
        db, owner, "Owner", category="workspace", type="workspace.member_joined", workspace_id=acme
    )
    theirs = seed(
        db, nok, "Nok", category="workspace", type="workspace.member_joined", workspace_id=acme
    )

    assert service.purge_for_removed_member(acme, nok.id) == 1

    assert db.select("notifications", id=mine["id"]) and not db.select(
        "notifications", id=theirs["id"]
    )


# --- retention --------------------------------------------------------------------------------


def test_retention_deletes_only_rows_older_than_90_days_in_batches(person, db, api):
    ada = person("Ada")
    old = [seed(db, ada, f"Old {n}", created_at=ago(days=91 + n)) for n in range(3)]
    fresh = seed(db, ada, "Fresh", created_at=ago(days=89))
    read_old = seed(db, ada, "Old but read", created_at=ago(days=120), read_at=ago(days=119))

    # Parallel tests may purge too, so assert on our rows, not on the count.
    assert service.purge_expired(batch_size=2) >= 0
    gone = {r["id"] for r in old} | {read_old["id"]}
    assert not any(db.select("notifications", id=i) for i in gone)
    assert db.select("notifications", id=fresh["id"])


def test_the_retention_job_runs_and_reports_success(person, db, api, monkeypatch, tmp_path):
    from policydesk_api.jobs import purge_notifications

    monkeypatch.setattr(purge_notifications.runtime, "state_directory", lambda: tmp_path)
    ada = person("Ada")
    old = seed(db, ada, "Old", created_at=ago(days=200))

    assert purge_notifications.main() == 0
    assert not db.select("notifications", id=old["id"])


def test_retention_deletes_notification_events_older_than_90_days(person, db, api):
    from tests.integration.test_audit_log import sql

    ada = person("Ada")
    ws = ada.new_workspace("Events Retention")
    old_id = service.record_event(
        "workspace.policy_published",
        workspace_id=ws,
        subject_type="policy",
        subject_id="p-old",
        link=f"/{ws}/policies/p-old",
    )
    fresh_id = service.record_event(
        "workspace.policy_published",
        workspace_id=ws,
        subject_type="policy",
        subject_id="p-fresh",
        link=f"/{ws}/policies/p-fresh",
    )
    assert old_id and fresh_id
    sql(
        "update public.notification_events "
        f"set occurred_at = now() - interval '91 days' where id = '{old_id}';"
    )
    sql(
        "update public.notification_events "
        f"set occurred_at = now() - interval '89 days' where id = '{fresh_id}';"
    )

    assert service.purge_expired(batch_size=2) >= 0
    assert not db.select("notification_events", id=old_id)
    assert db.select("notification_events", id=fresh_id)
