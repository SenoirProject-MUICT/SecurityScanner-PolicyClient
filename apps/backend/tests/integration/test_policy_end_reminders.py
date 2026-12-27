"""End-to-end tests for policy end-date reminders against the real database (KAN-73)."""

from datetime import UTC, date, datetime, timedelta

from policydesk_api.jobs import policy_end_reminders as job
from policydesk_api.services import notifications

EVENT_TYPE = "workspace.policy_ending_soon"
PREFERENCES = "/me/notifications/preferences"


def _add_member(owner, workspace, member, role="reviewer"):
    assert member.join(owner.join_code(workspace)["code"]).status_code == 200
    if role != "reviewer":
        row = owner.membership_in(workspace, member)
        assert owner.members("set-role", workspace, memberId=row["id"], role=role).is_success


def _seed_policy(
    db,
    workspace,
    owner_id,
    *,
    name="Access reviews every quarter",
    status="active",
    effective_until,
    effective_from=None,
) -> dict:
    row = {
        "workspace_id": workspace,
        "owner_id": owner_id,
        "created_by": "Author",
        "name": name,
        "description": "Private policy text that must not appear in notifications.",
        "status": status,
        "effective_from": effective_from,
        "effective_until": effective_until,
    }
    response = db.insert("policies", row)
    assert response.status_code == 201, response.text
    return response.json()[0]


def _reminders(db, workspace, **filters):
    return db.select("notifications", workspace_id=workspace, type=EVENT_TYPE, **filters)


def test_reminders_run_twice_never_duplicate_and_restart_on_new_end_date(person, db, api):
    owner, admin, reviewer = person("Owner"), person("Admin"), person("Reviewer")
    workspace = owner.new_workspace("Acme")
    _add_member(owner, workspace, admin, role="security_admin")
    _add_member(owner, workspace, reviewer, role="reviewer")

    today = date(2026, 12, 27)
    end_14 = (today + timedelta(days=14)).isoformat()  # 2027-01-10
    policy = _seed_policy(db, workspace, admin.id, effective_until=end_14)

    # First run on day 14: author (admin) gets author copy, owner gets admin copy; reviewer gets none.
    assert job.send_reminders(today=today) >= 2
    rows = _reminders(db, workspace)
    by_user = {row["user_id"]: row for row in rows}
    assert set(by_user) == {owner.id, admin.id}
    assert by_user[admin.id]["title"] == "Policy ends 10 Jan 2027: “Access reviews every quarter”"
    assert by_user[admin.id]["body"] == job.AUTHOR_EDITOR_BODY
    assert by_user[owner.id]["body"] == job.ADMIN_BODY
    assert by_user[owner.id]["link"] == f"/{workspace}/policies/{policy['id']}"
    assert "Private policy text" not in str(by_user[owner.id])
    assert by_user[owner.id]["dedupe_key"] == f"policy-end:{policy['id']}:{end_14}:14"

    # Running again on day 14 or on missed day 13/12 must never create a second row.
    job.send_reminders(today=today)
    job.send_reminders(today=today + timedelta(days=1))
    job.send_reminders(today=today + timedelta(days=2))
    assert len(_reminders(db, workspace)) == 2

    # Direct duplicate insert is refused by the database unique index.
    duplicate = db.insert(
        "notifications",
        {
            "user_id": owner.id,
            "workspace_id": workspace,
            "category": "workspace",
            "type": EVENT_TYPE,
            "title": "Duplicate",
            "dedupe_key": f"policy-end:{policy['id']}:{end_14}:14",
        },
    )
    assert duplicate.status_code == 409

    # Day 1 sends the 1-day reminder; running on day 0 does not duplicate it.
    job.send_reminders(today=today + timedelta(days=13))
    assert len(_reminders(db, workspace)) == 4
    job.send_reminders(today=today + timedelta(days=14))
    assert len(_reminders(db, workspace)) == 4

    # New end date restarts reminders for the new date.
    new_end = (today + timedelta(days=30)).isoformat()
    assert db.update(
        "policies",
        {"effective_until": new_end, "version": policy["version"] + 1},
        id=policy["id"],
    ).is_success
    job.send_reminders(today=today + timedelta(days=16))
    new_rows = [
        row
        for row in _reminders(db, workspace)
        if row["dedupe_key"] == f"policy-end:{policy['id']}:{new_end}:14"
    ]
    assert len(new_rows) == 2


def test_missed_days_inactive_draft_deleted_and_no_end_date(person, db, api):
    owner = person("Owner")
    workspace = owner.new_workspace("Acme")
    assert db.update("workspaces", {"policy_review_enabled": True}, id=workspace).is_success
    today = date(2026, 12, 27)
    two_days_late = (today + timedelta(days=12)).isoformat()
    too_late = (today + timedelta(days=11)).isoformat()
    last_day = today.isoformat()

    late_ok = _seed_policy(db, workspace, owner.id, name="Late OK", effective_until=two_days_late)
    _seed_policy(db, workspace, owner.id, name="Too late", effective_until=too_late)
    last_ok = _seed_policy(db, workspace, owner.id, name="Last day", effective_until=last_day)
    deleted = _seed_policy(db, workspace, owner.id, name="Deleted policy", effective_until=last_day)
    assert db.delete("policies", id=deleted["id"]).is_success
    _seed_policy(
        db, workspace, owner.id, name="Off policy", status="inactive", effective_until=last_day
    )
    _seed_policy(
        db, workspace, owner.id, name="Draft policy", status="draft", effective_until=last_day
    )
    _seed_policy(
        db, workspace, owner.id, name="Waiting policy", status="pending", effective_until=last_day
    )
    _seed_policy(
        db,
        workspace,
        owner.id,
        name="Sent back policy",
        status="rejected",
        effective_until=last_day,
    )
    _seed_policy(db, workspace, owner.id, name="No end date", effective_until=None)

    job.send_reminders(today=today)

    keys = sorted(row["dedupe_key"] for row in _reminders(db, workspace))
    assert keys == sorted(
        [
            f"policy-end:{late_ok['id']}:{two_days_late}:14",
            f"policy-end:{last_ok['id']}:{last_day}:1",
        ]
    )


def test_former_author_gets_none_reviewer_author_gets_readonly_copy(person, db, api):
    owner, former, reviewer_author = person("Owner"), person("Former"), person("Author")
    workspace = owner.new_workspace("Acme")
    _add_member(owner, workspace, former, role="security_admin")
    _add_member(owner, workspace, reviewer_author, role="reviewer")
    end_14 = (date(2026, 12, 27) + timedelta(days=14)).isoformat()

    p_former = _seed_policy(db, workspace, former.id, name="Former policy", effective_until=end_14)
    p_reviewer = _seed_policy(
        db, workspace, reviewer_author.id, name="Reviewer policy", effective_until=end_14
    )
    assert former.members("leave-workspace", workspace).is_success

    job.send_reminders(today=date(2026, 12, 27))

    former_rows = _reminders(db, workspace, dedupe_key=f"policy-end:{p_former['id']}:{end_14}:14")
    assert [row["user_id"] for row in former_rows] == [owner.id]

    reviewer_rows = {
        row["user_id"]: row
        for row in _reminders(
            db, workspace, dedupe_key=f"policy-end:{p_reviewer['id']}:{end_14}:14"
        )
    }
    assert set(reviewer_rows) == {owner.id, reviewer_author.id}
    assert reviewer_rows[reviewer_author.id]["body"] == job.AUTHOR_READONLY_BODY
    assert reviewer_rows[owner.id]["body"] == job.ADMIN_BODY


def test_personal_and_workspace_notification_settings_are_respected(person, db, api):
    owner, admin, author = person("Owner"), person("Admin"), person("Author")
    workspace = owner.new_workspace("Acme")
    _add_member(owner, workspace, admin, role="security_admin")
    _add_member(owner, workspace, author, role="reviewer")
    path = f"/workspaces/{workspace}/notification-rules"

    rules = {rule["type"]: rule for rule in owner.get(path).json()["rules"]}
    assert rules[EVENT_TYPE] == {
        "type": EVENT_TYPE,
        "enabled": True,
        "roles": ["owner", "security_admin"],
        "allowedRoles": ["owner", "security_admin"],
        "defaultRoles": ["owner", "security_admin"],
    }

    end_14 = (date(2026, 12, 27) + timedelta(days=14)).isoformat()
    policy = _seed_policy(db, workspace, author.id, effective_until=end_14)

    # Turning the workspace rule off stops reminders for admins; active author still gets theirs.
    assert owner.put(
        path,
        json={
            "rules": [{"type": EVENT_TYPE, "enabled": False, "roles": ["owner", "security_admin"]}]
        },
    ).is_success
    job.send_reminders(today=date(2026, 12, 27))
    assert [row["user_id"] for row in _reminders(db, workspace)] == [author.id]

    # Personal workspace preference off stops the reminder even for the author.
    end_1 = (date(2026, 12, 27) + timedelta(days=1)).isoformat()
    assert db.update(
        "policies",
        {"effective_until": end_1, "version": policy["version"] + 1},
        id=policy["id"],
    ).is_success
    assert author.put(PREFERENCES, json={"app": True, "workspace": False}).is_success
    assert owner.put(
        path, json={"rules": [{"type": EVENT_TYPE, "enabled": True, "roles": ["owner"]}]}
    ).is_success
    job.send_reminders(today=date(2026, 12, 27))
    new_rows = _reminders(db, workspace, dedupe_key=f"policy-end:{policy['id']}:{end_1}:1")
    assert [row["user_id"] for row in new_rows] == [owner.id]


def test_long_policy_name_and_job_entrypoint_succeed(person, db, api, monkeypatch, tmp_path):
    owner = person("Owner")
    workspace = owner.new_workspace("Acme")
    monkeypatch.setattr(job.runtime, "state_directory", lambda: tmp_path)
    end_1 = (datetime.now(UTC).date() + timedelta(days=1)).isoformat()
    _seed_policy(db, workspace, owner.id, name="Very long policy name " * 10, effective_until=end_1)

    assert job.main() == 0
    rows = _reminders(db, workspace)
    assert len(rows) == 1
    assert len(rows[0]["title"]) <= 140
    assert rows[0]["title"].endswith("…”")
    assert notifications.CATALOGUE[EVENT_TYPE].category == "workspace"
