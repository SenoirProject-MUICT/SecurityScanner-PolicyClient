"""Integration tests for B1 bell notifications, direct links, rules and neutral events (KAN-120)."""

# Imported fixtures are used as arguments, which reads as a redefinition.
# ruff: noqa: F811

from datetime import UTC, datetime, timedelta

from policydesk_api.services import notifications
from tests.integration.test_audit_log import sql
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401


def _now(**delta) -> str:
    return (datetime.now(UTC) + timedelta(**delta)).isoformat()


def _store_scan(
    db,
    *,
    workspace: str,
    repo: str,
    connection: str,
    run_id: int,
    pr: int = 1,
    head: str | None = None,
    verdict: str = "block",
    source: str = "webhook",
    advisory: bool = False,
    completed_at: str | None = None,
) -> str:
    response = db.rpc(
        "store_scan_attempt",
        {
            "p_connection_id": connection,
            "p_files": [],
            "p_findings": [],
            "p_run": {
                "workspace_id": workspace,
                "repository_id": repo,
                "provider_run_id": run_id,
                "run_attempt": 1,
                "pr_number": pr,
                "head_sha": head or f"{run_id:040x}",
                "event_name": "pull_request",
                "workflow_path": ".github/workflows/skillscan.yml",
                "source": source,
                "authority": "advisory" if advisory else "trusted",
                "advisory_reason": "fork" if advisory else None,
                "status": "completed",
                "verdict": verdict,
                "severity_counts": {"high": 1} if verdict == "block" else {},
                "category_counts": {"secrets": 1} if verdict == "block" else {},
                "completed_at": completed_at or _now(minutes=-1),
            },
        },
    )
    assert response.is_success, response.text
    return db.select("scan_runs", repository_id=repo, provider_run_id=run_id)[0]["id"]


def test_notification_events_table_is_server_only(person, anon, db):
    ada = person("Ada")
    workspace = ada.new_workspace("Acme")
    event_id = notifications.record_event(
        "workspace.policy_published",
        workspace_id=workspace,
        subject_type="policy",
        subject_id="p-1",
        link=f"/{workspace}/policies/p-1",
        data={"policy_id": "p-1", "policy": "Secrets"},
    )
    assert event_id

    assert ada.rest.http.get("notification_events").status_code in (401, 403)
    assert anon.http.get("notification_events").status_code in (401, 403)
    assert ada.rest.insert(
        "notification_events", {"category": "workspace", "type": "workspace.policy_published"}
    ).status_code in (401, 403)
    assert db.select("notification_events", id=event_id)


def test_scan_review_assigned_stores_direct_review_link(db, scanner_workspace):
    owner, _, admin, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=10,
        verdict="review",
        completed_at=_now(minutes=-2),
    )

    reviews = db.select("scan_reviews", workspace_id=workspace)
    assert len(reviews) == 1
    review = reviews[0]
    rows = db.select("notifications", workspace_id=workspace, type="workspace.scan_review_assigned")
    assert len(rows) == 1
    assert rows[0]["link"] == f"/{workspace}/security-reviews/{review['id']}"
    assert rows[0]["user_id"] in {owner.id, admin.id}


def test_scan_blocked_rules_once_per_pr_pass_then_block_daily_and_no_initial_imports(
    db, scanner_workspace
):
    owner, reviewer, admin, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update(
        "repositories",
        {"is_linked": True, "last_synced_at": _now(hours=-3)},
        id=repo,
    ).is_success
    # Backdate last_linked_at so reconciliation scans inside the last 24h after linking qualify.
    assert db.update("repositories", {"last_linked_at": _now(hours=-3)}, id=repo).is_success

    # 1. Old scan (> 24h) is never reported.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=1,
        pr=1,
        verdict="block",
        completed_at=_now(hours=-25),
    )
    assert not notifications.notify_scan_blocked(repo, 1, 1)

    # 2. Advisory blocked scan is never reported.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=2,
        pr=2,
        verdict="block",
        advisory=True,
        completed_at=_now(minutes=-5),
    )
    assert not notifications.notify_scan_blocked(repo, 2, 1)

    # 3. Reconciliation scan before last_linked_at is never reported.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=3,
        pr=3,
        verdict="block",
        source="reconciliation",
        completed_at=_now(hours=-5),
    )
    assert not notifications.notify_scan_blocked(repo, 3, 1)

    # 4. Reconciliation scan after last_linked_at and within 24h (synced repo) IS reported.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=4,
        pr=4,
        verdict="block",
        source="reconciliation",
        completed_at=_now(hours=-1),
    )
    assert notifications.notify_scan_blocked(repo, 4, 1)
    pr4_notices = db.select("notifications", workspace_id=workspace, type="workspace.scan_blocked")
    assert {row["user_id"] for row in pr4_notices} == {owner.id, admin.id}
    assert reviewer.id not in {row["user_id"] for row in pr4_notices}

    # 5. Another blocked commit on PR #4 stays quiet (even without a pass).
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=5,
        pr=4,
        verdict="block",
        completed_at=_now(minutes=-20),
    )
    assert not notifications.notify_scan_blocked(repo, 5, 1)

    # 6. Pass then block within 24h stays quiet (at most once a day).
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=6,
        pr=4,
        verdict="allow",
        completed_at=_now(minutes=-10),
    )
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=7,
        pr=4,
        verdict="block",
        completed_at=_now(minutes=-5),
    )
    assert not notifications.notify_scan_blocked(repo, 7, 1)

    # 7. Move the previous event back 25h: now pass-then-block DOES alert again.
    prev = db.select("notification_events", workspace_id=workspace, type="workspace.scan_blocked")[
        0
    ]
    sql(
        f"update public.notification_events set occurred_at = now() - interval '25 hours' "
        f"where id = '{prev['id']}';"
    )
    assert notifications.notify_scan_blocked(repo, 7, 1)

    # 8. Reconciliation while last_synced_at is NULL (initial connect) never alerts.
    assert db.update("repositories", {"last_synced_at": None}, id=repo).is_success
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=8,
        pr=8,
        verdict="block",
        source="reconciliation",
        completed_at=_now(minutes=-5),
    )
    assert not notifications.notify_scan_blocked(repo, 8, 1)


def test_scan_blocked_skips_closed_and_merged_pull_requests(db, scanner_workspace):
    _, _, _, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success

    for pr_num, run_id, pr_state in ((11, 101, "closed"), (12, 102, "merged")):
        ins = db.insert(
            "merge_requests",
            {
                "workspace_id": workspace,
                "repository_id": repo,
                "provider": "github",
                "provider_request_id": 9000 + pr_num,
                "number": pr_num,
                "title": f"PR {pr_num}",
                "state": pr_state,
                "head_sha": f"{run_id:040x}",
                "source_branch": f"feat-{pr_num}",
                "target_branch": "main",
                "html_url": f"https://github.com/org/repo/pull/{pr_num}",
                "provider_created_at": _now(hours=-1),
                "provider_updated_at": _now(minutes=-1),
            },
        )
        assert ins.status_code == 201, ins.text
        _store_scan(
            db,
            workspace=workspace,
            repo=repo,
            connection=connection,
            run_id=run_id,
            pr=pr_num,
            verdict="block",
            completed_at=_now(minutes=-2),
        )
        assert not notifications.notify_scan_blocked(repo, run_id, 1)

    assert not db.select(
        "notification_events", workspace_id=workspace, type="workspace.scan_blocked"
    )
    assert not db.select("notifications", workspace_id=workspace, type="workspace.scan_blocked")


def test_scan_blocked_state_survives_90_day_event_retention(db, scanner_workspace):
    _, _, _, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success

    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=201,
        pr=21,
        verdict="block",
        completed_at=_now(minutes=-30),
    )
    assert notifications.notify_scan_blocked(repo, 201, 1)
    [ev] = db.select("notification_events", workspace_id=workspace, type="workspace.scan_blocked")

    # Age the event beyond 90 days and purge it.
    sql(
        f"update public.notification_events set occurred_at = now() - interval '91 days' "
        f"where id = '{ev['id']}';"
    )
    sql(
        f"update public.scan_blocked_alert_state set last_alerted_at = now() - interval '91 days' "
        f"where workspace_id = '{workspace}' and repository_id = '{repo}' and pr_number = 21;"
    )
    assert notifications.purge_expired_events(batch_size=100) >= 1
    assert not db.select("notification_events", id=ev["id"])

    # Another blocked scan with NO intervening pass still stays quiet.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=202,
        pr=21,
        verdict="block",
        completed_at=_now(minutes=-20),
    )
    assert not notifications.notify_scan_blocked(repo, 202, 1)

    # Pass then block DOES alert again.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=203,
        pr=21,
        verdict="allow",
        completed_at=_now(minutes=-10),
    )
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=204,
        pr=21,
        verdict="block",
        completed_at=_now(minutes=-5),
    )
    assert notifications.notify_scan_blocked(repo, 204, 1)


def test_policy_notifications_approval_change_cooldown_and_defaults(person, db):
    owner, admin, reviewer = person("Owner"), person("Admin"), person("Reviewer")
    workspace = owner.new_workspace("Acme")
    owner.review(workspace, True)
    for member in (admin, reviewer):
        assert member.join(owner.join_code(workspace)["code"]).status_code == 200
    owner.members(
        "set-role",
        workspace,
        memberId=owner.membership_in(workspace, admin)["id"],
        role="security_admin",
    )

    # Admin submits a policy -> owner gets waiting approval; admin & reviewer do not.
    policy = admin.policy(workspace, name="Secrets in code")
    waiting = db.select(
        "notifications", workspace_id=workspace, type="workspace.policy_waiting_approval"
    )
    assert [row["user_id"] for row in waiting] == [owner.id]
    assert waiting[0]["link"] == f"/{workspace}/policies/{policy['id']}"

    # Owner rejects -> admin gets personal notice with NO rejection reason.
    reason = "Secret internal rejection explanation"
    rejected = owner.post(
        f"/policies/{policy['id']}/reject",
        workspace,
        json={"note": reason, "expectedVersion": policy["version"]},
    )
    assert rejected.status_code == 200, rejected.text
    rej_rows = db.select("notifications", workspace_id=workspace, type="workspace.policy_rejected")
    assert [row["user_id"] for row in rej_rows] == [admin.id]
    assert rej_rows[0]["body"] == "The reason stays in Zentra."
    assert reason not in str(rej_rows[0])
    rej_events = db.select(
        "notification_events", workspace_id=workspace, type="workspace.policy_rejected"
    )
    assert len(rej_events) == 1
    assert reason not in str(rej_events[0])

    # Resubmit and approve -> admin gets policy_approved; policy_published event written (no bell).
    submitted = admin.post(
        f"/policies/{policy['id']}/submit",
        workspace,
        json={"note": "Fixed", "expectedVersion": rejected.json()["version"]},
    )
    assert submitted.status_code == 200, submitted.text
    approved = owner.post(
        f"/policies/{policy['id']}/approve",
        workspace,
        json={"note": "Ship it", "expectedVersion": submitted.json()["version"]},
    )
    assert approved.status_code == 200, approved.text
    app_rows = db.select("notifications", workspace_id=workspace, type="workspace.policy_approved")
    assert [row["user_id"] for row in app_rows] == [admin.id]
    assert db.select(
        "notification_events", workspace_id=workspace, type="workspace.policy_published"
    )
    assert not db.select("notifications", workspace_id=workspace, type="workspace.policy_published")

    # Turn review off and enable policy_changed for reviewers; edit twice within 1 hour -> 1 event & 1 bell.
    owner.review(workspace, False)
    active = approved.json()
    assert owner.put(
        f"/workspaces/{workspace}/notification-rules",
        json={
            "rules": [{"type": "workspace.policy_changed", "enabled": True, "roles": ["reviewer"]}]
        },
    ).is_success
    first_edit = owner.put(
        f"/policies/{active['id']}",
        workspace,
        json={
            "name": "Secrets in code",
            "description": "Updated once",
            "labels": active["labels"],
            "status": "active",
            "expectedVersion": active["version"],
        },
    )
    assert first_edit.status_code == 200, first_edit.text
    second_edit = owner.put(
        f"/policies/{active['id']}",
        workspace,
        json={
            "name": "Secrets in code",
            "description": "Updated twice",
            "labels": first_edit.json()["labels"],
            "status": "active",
            "expectedVersion": first_edit.json()["version"],
        },
    )
    assert second_edit.status_code == 200, second_edit.text

    changed_events = db.select(
        "notification_events", workspace_id=workspace, type="workspace.policy_changed"
    )
    changed_bells = db.select(
        "notifications", workspace_id=workspace, type="workspace.policy_changed"
    )
    assert len(changed_events) == 1
    assert [row["user_id"] for row in changed_bells] == [reviewer.id]

    # Turn policy off -> policy_deactivated neutral event only (no bell).
    off = owner.patch(f"/policies/{active['id']}/status", workspace, json={"status": "inactive"})
    assert off.status_code == 200, off.text
    assert db.select(
        "notification_events", workspace_id=workspace, type="workspace.policy_deactivated"
    )
    assert not db.select(
        "notifications", workspace_id=workspace, type="workspace.policy_deactivated"
    )


def test_removed_obsolete_rules_are_gone_from_api_and_surviving_rules_remain(person, db):
    owner = person("Owner")
    workspace = owner.new_workspace("Acme")
    path = f"/workspaces/{workspace}/notification-rules"
    rules = owner.get(path).json()["rules"]
    types = {rule["type"] for rule in rules}

    assert "workspace.pr_needs_attention" not in types
    assert "workspace.pr_opened" not in types
    assert {
        "workspace.scan_blocked",
        "workspace.policy_waiting_approval",
        "workspace.policy_changed",
    } <= types
    by_type = {rule["type"]: rule for rule in rules}
    assert by_type["workspace.policy_changed"]["enabled"] is False
    assert by_type["workspace.scan_blocked"]["enabled"] is True
    assert by_type["workspace.scan_blocked"]["roles"] == ["owner", "security_admin"]
    assert by_type["workspace.policy_waiting_approval"]["enabled"] is True
    assert by_type["workspace.policy_waiting_approval"]["roles"] == ["owner", "security_admin"]


def test_blocked_scan_alerts_after_stale_pr_head_catches_up(db, scanner_workspace):
    owner, _, admin, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success

    old_head = "1" * 40
    new_head = "2" * 40
    mr = db.insert(
        "merge_requests",
        {
            "workspace_id": workspace,
            "repository_id": repo,
            "provider": "github",
            "provider_request_id": 501,
            "number": 51,
            "title": "Behind head",
            "html_url": "https://github.com/org/repo/pull/51",
            "state": "open",
            "author_login": "dev",
            "source_branch": "feat",
            "target_branch": "main",
            "head_sha": old_head,
            "base_sha": "0" * 40,
            "provider_created_at": _now(hours=-1),
            "provider_updated_at": _now(hours=-1),
        },
    )
    assert mr.is_success, mr.text
    mr_id = mr.json()[0]["id"]

    # Blocked scan for new_head arrives while PR mirror is still on old_head -> not current yet.
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=510,
        pr=51,
        head=new_head,
        verdict="block",
        completed_at=_now(minutes=-2),
    )
    assert not notifications.notify_scan_blocked(repo, 510, 1)
    assert not db.select("notifications", workspace_id=workspace, type="workspace.scan_blocked")

    # PR head catches up -> trigger marks run current, notify_current_blocked_scan sends once.
    assert db.update("merge_requests", {"head_sha": new_head}, id=mr_id).is_success
    assert notifications.notify_current_blocked_scan(repo, 51) is True
    alerts = db.select("notifications", workspace_id=workspace, type="workspace.scan_blocked")
    assert {row["user_id"] for row in alerts} == {owner.id, admin.id}

    # Same update again -> no second alert.
    assert notifications.notify_current_blocked_scan(repo, 51) is False
    alerts_after = db.select("notifications", workspace_id=workspace, type="workspace.scan_blocked")
    assert len(alerts_after) == len(alerts)

    # Blocked scan older than 24h behind old head -> head catches up -> no alert.
    old_mr = db.insert(
        "merge_requests",
        {
            "workspace_id": workspace,
            "repository_id": repo,
            "provider": "github",
            "provider_request_id": 502,
            "number": 52,
            "title": "Old blocked PR",
            "html_url": "https://github.com/org/repo/pull/52",
            "state": "open",
            "author_login": "dev",
            "source_branch": "old",
            "target_branch": "main",
            "head_sha": "3" * 40,
            "base_sha": "0" * 40,
            "provider_created_at": _now(hours=-26),
            "provider_updated_at": _now(hours=-26),
        },
    )
    assert old_mr.is_success, old_mr.text
    old_mr_id = old_mr.json()[0]["id"]
    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=520,
        pr=52,
        head="4" * 40,
        verdict="block",
        completed_at=_now(hours=-25),
    )
    assert db.update("merge_requests", {"head_sha": "4" * 40}, id=old_mr_id).is_success
    assert notifications.notify_current_blocked_scan(repo, 52) is False
    assert not db.select(
        "notification_events",
        workspace_id=workspace,
        type="workspace.scan_blocked",
        subject_id=f"{repo}:52",
    )


def test_unassigned_scan_review_does_not_record_assignment_event(db, scanner_workspace):
    owner, _, admin, _, workspace, _, repo, _ = scanner_workspace
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success
    # Turn off self-approval and link both owner & admin as the PR author so nobody can be assigned.
    assert db.insert(
        "scan_review_settings",
        {"workspace_id": workspace, "allow_self_approval": False},
    ).is_success
    for gh_id, member in enumerate((owner, admin), start=8001):
        assert db.insert(
            "github_user_links",
            {
                "user_id": member.id,
                "github_user_id": gh_id,
                "github_login": "dev",
                "access_token": "x",
            },
        ).is_success
    assert db.insert(
        "scan_pull_authors",
        {
            "repository_id": repo,
            "pr_number": 99,
            "author_id": 8001,
            "user_ids": [owner.id, admin.id],
        },
    ).is_success

    _store_scan(
        db,
        workspace=workspace,
        repo=repo,
        connection=connection,
        run_id=990,
        pr=99,
        verdict="review",
        completed_at=_now(minutes=-1),
    )

    reviews = db.select("scan_reviews", workspace_id=workspace, pr_number=99)
    assert len(reviews) == 1
    assert reviews[0]["assignee_id"] is None
    assert not db.select(
        "notification_events",
        workspace_id=workspace,
        type="workspace.scan_review_assigned",
        subject_id=reviews[0]["id"],
    )
