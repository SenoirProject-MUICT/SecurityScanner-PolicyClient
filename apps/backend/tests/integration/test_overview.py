"""Integration tests for GET /workspaces/{workspace_id}/overview and /overview/dates."""

import subprocess
from datetime import UTC, datetime, timedelta

import pytest

from tests.integration.test_disconnected_repositories import psql_command

pytestmark = pytest.mark.integration


def _sha(seed: int) -> str:
    return f"{seed:040x}"


def _setup_workspace(person, github, db, *, repo_name="skills-repo"):
    owner = person("OverviewOwner")
    workspace = owner.new_workspace("Northwind Security")
    code = owner.join_code(workspace)["code"]
    sec_admin = person("OverviewAdmin")
    reviewer = person("OverviewReviewer")
    invitee = person("OverviewInvitee")
    outsider = person("OverviewOutsider")
    outsider_ws = outsider.new_workspace("Other Workspace")
    for joiner in (sec_admin, reviewer):
        assert joiner.join(code).status_code == 200
    sec_row = owner.membership_in(workspace, sec_admin)["id"]
    assert (
        owner.members("set-role", workspace, memberId=sec_row, role="security_admin").status_code
        == 200
    )
    assert (
        owner.post(
            f"/workspaces/{workspace}/email-invites",
            json={"email": invitee.email, "delivery": "copy"},
        ).status_code
        == 201
    )

    installation = github.install(repo_name, owned=True)
    github.open_pull(installation, repo_name, 10, title="First PR")
    github.open_pull(installation, repo_name, 11, title="Second PR")
    owner.connect(workspace, installation)
    connection_id = owner.connections(workspace)[0]["id"]
    repo_id = db.select("repositories", workspace_id=workspace)[0]["id"]
    prs = db.select("merge_requests", workspace_id=workspace)
    pr_by_num = {pr["number"]: pr for pr in prs}

    return {
        "workspace": workspace,
        "owner": owner,
        "admin": sec_admin,
        "reviewer": reviewer,
        "invitee": invitee,
        "outsider": outsider,
        "outsider_ws": outsider_ws,
        "connection_id": connection_id,
        "repo_id": repo_id,
        "repo_name": repo_name,
        "prs": pr_by_num,
    }


def _insert_scan(
    db,
    *,
    workspace_id: str,
    repository_id: str,
    run_id: int,
    head_sha: str,
    completed_at: datetime | None,
    verdict: str | None = "allow",
    authority: str = "trusted",
    advisory_reason: str | None = None,
    status: str = "completed",
    run_attempt: int = 1,
    pr_number: int | None = None,
    merge_request_id: str | None = None,
    is_current_trusted: bool = False,
    severity_counts: dict | None = None,
    workflow_path: str = ".github/workflows/skillscan.yml",
):
    row = {
        "workspace_id": workspace_id,
        "repository_id": repository_id,
        "provider_run_id": run_id,
        "run_attempt": run_attempt,
        "pr_number": pr_number,
        "merge_request_id": merge_request_id,
        "head_sha": head_sha,
        "event_name": "pull_request",
        "workflow_path": workflow_path,
        "source": "github_actions",
        "authority": authority,
        "advisory_reason": advisory_reason,
        "status": status,
        "verdict": verdict,
        "severity_counts": severity_counts or {},
        "completed_at": completed_at.isoformat() if completed_at else None,
        "is_current_trusted": is_current_trusted,
    }
    response = db.insert("scan_runs", row)
    assert response.status_code in (200, 201), response.text
    return response.json()[0]


def test_overview_now_roles_hide_restricted_data_and_never_call_github(
    person, github, db, monkeypatch
):
    env = _setup_workspace(person, github, db)
    ws = env["workspace"]
    owner, admin, reviewer, outsider = env["owner"], env["admin"], env["reviewer"], env["outsider"]

    # Backdate workspace so older reviews/policies make sense.
    ws_start = datetime(2026, 3, 12, 8, 0, tzinfo=UTC)
    db.update("workspaces", {"created_at": ws_start.isoformat()}, id=ws)

    # Mark repo scanner detected_waiting and trust enabled, with one active scan and one open PR finding.
    db.insert(
        "repository_scanner_settings",
        {
            "repository_id": env["repo_id"],
            "detected_workflow_path": ".github/workflows/skillscan.yml",
            "detected_status": "detected_waiting",
            "detection_snapshot": {
                "status": "detected_waiting",
                "workflow_path": ".github/workflows/skillscan.yml",
            },
        },
    )

    pr10 = env["prs"][10]
    pr11 = env["prs"][11]
    sha10, sha11 = _sha(10), _sha(11)
    db.update("merge_requests", {"head_sha": sha10}, id=pr10["id"])
    db.update("merge_requests", {"head_sha": sha11}, id=pr11["id"])
    now = datetime.now(UTC)

    # Blocked open PR with findings
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=101,
        head_sha=sha10,
        completed_at=now - timedelta(hours=2),
        verdict="block",
        pr_number=10,
        merge_request_id=pr10["id"],
        is_current_trusted=True,
        severity_counts={"critical": 1, "high": 2, "medium": 0, "low": 1, "info": 0},
    )
    # Review-verdict open PR with error -> actually let's insert an error scan on PR 11
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=102,
        head_sha=sha11,
        completed_at=now - timedelta(hours=1),
        verdict="error",
        pr_number=11,
        merge_request_id=pr11["id"],
        is_current_trusted=True,
        severity_counts={},
    )

    # Open security reviews at different ages (0.5d, 2d, 4d, 9d), created via store_scan_attempt.
    age_by_pr = {101: 12, 102: 48, 103: 96, 104: 216}
    for pr_num, age_hours in age_by_pr.items():
        created = now - timedelta(hours=age_hours)
        resp = db.rpc(
            "store_scan_attempt",
            {
                "p_connection_id": env["connection_id"],
                "p_files": [],
                "p_findings": [],
                "p_run": {
                    "workspace_id": ws,
                    "repository_id": env["repo_id"],
                    "provider_run_id": 200 + pr_num,
                    "run_attempt": 1,
                    "pr_number": pr_num,
                    "head_sha": _sha(pr_num),
                    "event_name": "pull_request",
                    "workflow_path": f".github/workflows/r{pr_num}.yml",
                    "source": "webhook",
                    "authority": "trusted",
                    "advisory_reason": None,
                    "status": "completed",
                    "verdict": "review",
                    "content_hash": f"{pr_num:064x}",
                    "policy_version": "1",
                    "severity_counts": ({"high": 1} if pr_num == 104 else {"medium": 1}),
                    "category_counts": {"prompt-injection": 1},
                    "scanner_version": "1.4.0",
                    "rulepack_version": "1",
                    "completed_at": created.isoformat(),
                },
            },
        )
        assert resp.is_success, resp.text
        update_sql = (
            f"update public.scan_reviews set created_at = '{created.isoformat()}' "
            f"where workspace_id = '{ws}' and pr_number = {pr_num};"
        )
        res = subprocess.run(
            [*psql_command(), "-v", "ON_ERROR_STOP=1"],
            input=update_sql,
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert res.returncode == 0, res.stderr

    # Policies: 1 pending approval, 1 draft, 1 ending within 6 days
    owner.review(ws, True)
    admin.policy(ws, name="Waiting approval")
    admin.post("/policies", ws, json={"name": "Draft note", "status": "draft"})
    soon = (now.date() + timedelta(days=3)).isoformat()
    ending_resp = admin.post(
        "/policies",
        ws,
        json={"name": "Ending soon", "status": "active", "effectiveUntil": soon},
    )
    assert ending_resp.status_code == 201, ending_resp.text
    approve_resp = owner.post(
        f"/policies/{ending_resp.json()['id']}/approve", ws, json={"expectedVersion": 1}
    )
    assert approve_resp.status_code == 200, approve_resp.text

    # Ensure no GitHub calls happen during GET /overview.
    import httpx

    from policydesk_api.integrations.github import get_github_app

    github_requests: list[str] = []

    def fail_on_github(request: httpx.Request) -> httpx.Response:
        github_requests.append(str(request.url))
        raise AssertionError(f"Unexpected GitHub call: {request.method} {request.url}")

    monkeypatch.setattr(
        get_github_app(), "http", httpx.Client(transport=httpx.MockTransport(fail_on_github))
    )

    owner_resp = owner.get(f"/workspaces/{ws}/overview", ws)
    assert owner_resp.status_code == 200, owner_resp.text
    owner_data = owner_resp.json()

    admin_resp = admin.get(f"/workspaces/{ws}/overview", ws)
    assert admin_resp.status_code == 200, admin_resp.text
    admin_data = admin_resp.json()

    rev_resp = reviewer.get(f"/workspaces/{ws}/overview", ws)
    assert rev_resp.status_code == 200, rev_resp.text
    rev_data = rev_resp.json()

    assert github_requests == []

    # Non-member refused
    assert outsider.get(f"/workspaces/{ws}/overview", ws).status_code == 403

    # Owner sees everything
    assert owner_data["reviews_waiting"]["total"] == 4
    assert owner_data["reviews_waiting"]["buckets"] == {
        "under_1_day": 1,
        "days_1_to_2": 1,
        "days_3_to_6": 1,
        "days_7_or_more": 1,
    }
    assert owner_data["needs"]["reviews"]["count"] == 4
    assert owner_data["needs"]["blocked"]["count"] == 1
    assert owner_data["needs"]["failed"]["count"] == 1
    assert owner_data["needs"]["approve"]["count"] == 1
    assert owner_data["needs"]["drafts"]["count"] == 1
    assert owner_data["needs"]["ending"]["count"] == 1
    assert owner_data["needs"]["invites"]["count"] == 1
    assert owner_data["needs"]["invites"]["items"][0]["email"] == env["invitee"].email
    assert owner_data["audit_started_at"] is not None

    # Security admin sees reviews & audit, NOT invites
    assert admin_data["reviews_waiting"]["total"] == 4
    assert admin_data["needs"]["reviews"]["count"] == 4
    assert admin_data["needs"]["invites"] is None
    assert env["invitee"].email not in admin_resp.text
    assert admin_data["audit_started_at"] is not None

    # Reviewer sees scanners, blocked, failed, ending; NO reviews, approve, drafts, invites, audit
    assert rev_data["reviews_waiting"] is None
    assert rev_data["needs"]["reviews"] is None
    assert rev_data["needs"]["approve"] is None
    assert rev_data["needs"]["drafts"] is None
    assert rev_data["needs"]["invites"] is None
    assert rev_data["audit_started_at"] is None
    assert rev_data["needs"]["blocked"]["count"] == 1
    assert rev_data["needs"]["failed"]["count"] == 1
    assert rev_data["needs"]["ending"]["count"] == 1
    assert env["invitee"].email not in rev_resp.text

    # Open PR findings on repository
    repo_entry = next(r for r in owner_data["repositories"] if r["id"] == env["repo_id"])
    assert repo_entry["open_pr_findings"] == {
        "critical": 1,
        "high": 2,
        "medium": 0,
        "low": 1,
        "info": 0,
    }

    # Today's dates call returns real audit entries for owner/admin (never reviewer)
    # and policy changes for all active members.
    today = now.date().isoformat()
    owner_dates = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": today, "to": today, "time_zone": "UTC"},
    )
    assert owner_dates.status_code == 200, owner_dates.text
    owner_dates_json = owner_dates.json()
    assert owner_dates_json["important_changes"]["items"]
    assert any(
        item["action"] == "github.connected"
        for item in owner_dates_json["important_changes"]["items"]
    )
    assert owner_dates_json["policy_changes"]

    admin_dates = admin.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": today, "to": today, "time_zone": "UTC"},
    )
    assert admin_dates.status_code == 200, admin_dates.text
    assert admin_dates.json()["important_changes"]["items"]

    rev_dates = reviewer.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": today, "to": today, "time_zone": "UTC"},
    )
    assert rev_dates.status_code == 200, rev_dates.text
    assert rev_dates.json()["important_changes"] is None
    assert rev_dates.json()["policy_changes"]


def test_overview_dates_dedupes_commits_excludes_advisory_and_isolates_workspaces(
    person, github, db
):
    env = _setup_workspace(person, github, db)
    ws = env["workspace"]
    owner, reviewer = env["owner"], env["reviewer"]
    ws_start = datetime(2026, 3, 12, 0, 0, tzinfo=UTC)
    db.update("workspaces", {"created_at": ws_start.isoformat()}, id=ws)

    # Another workspace's scan must never leak in.
    other_install = github.install("other-repo", owned=True)
    env["outsider"].connect(env["outsider_ws"], other_install)
    other_repo = db.select("repositories", workspace_id=env["outsider_ws"])[0]["id"]
    _insert_scan(
        db,
        workspace_id=env["outsider_ws"],
        repository_id=other_repo,
        run_id=999,
        head_sha=_sha(999),
        completed_at=datetime(2026, 12, 10, 12, 0, tzinfo=UTC),
        verdict="block",
    )

    # Old commit outside range
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=1,
        head_sha=_sha(1),
        completed_at=datetime(2026, 10, 15, 12, 0, tzinfo=UTC),
        verdict="block",
    )

    # Commit scanned twice: first block on Dec 5, then allow on Dec 8 -> counts ONCE on Dec 8 as allow
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=2,
        head_sha=_sha(2),
        completed_at=datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
        verdict="block",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=3,
        head_sha=_sha(2),
        completed_at=datetime(2026, 12, 8, 15, 0, tzinfo=UTC),
        verdict="allow",
    )

    # Pending scan ignored
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=4,
        head_sha=_sha(4),
        completed_at=None,
        status="pending",
        verdict=None,
    )

    # Trusted scan NOT overwritten by later advisory scan; advisory counted in untrusted_count
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=5,
        head_sha=_sha(5),
        completed_at=datetime(2026, 12, 6, 9, 0, tzinfo=UTC),
        verdict="review",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=6,
        head_sha=_sha(5),
        completed_at=datetime(2026, 12, 7, 9, 0, tzinfo=UTC),
        verdict="allow",
        authority="advisory",
        advisory_reason="workflow_changed",
    )

    # Advisory-only commit (scanned twice) counts as 1 untrusted_count
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=7,
        head_sha=_sha(7),
        completed_at=datetime(2026, 12, 9, 9, 0, tzinfo=UTC),
        verdict="block",
        authority="advisory",
        advisory_reason="fork",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=8,
        head_sha=_sha(7),
        completed_at=datetime(2026, 12, 9, 10, 0, tzinfo=UTC),
        verdict="allow",
        authority="advisory",
        advisory_reason="fork",
    )

    # Previous-period commit (Nov 25)
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=9,
        head_sha=_sha(9),
        completed_at=datetime(2026, 11, 25, 12, 0, tzinfo=UTC),
        verdict="block",
    )

    # Query Dec 1 to Dec 10 (10 days -> previous is Nov 21 to Nov 30)
    resp = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["range"]["days"] == 10
    assert data["range"]["unit"] == "day"
    assert data["range"]["previous"] == {"from": "2026-11-21", "to": "2026-11-30"}
    assert data["scans"]["total"] == 2
    assert data["scans"]["counts"] == {
        "allow": 1,
        "review": 1,
        "block": 0,
        "error": 0,
        "nothing_to_scan": 0,
    }
    assert data["scans"]["untrusted_count"] == 2
    assert len(data["scans"]["recent"]) == 2
    assert data["scans"]["previous"]["total"] == 1
    assert data["scans"]["previous"]["counts"]["block"] == 1

    by_day = {b["start"]: b for b in data["scans"]["buckets"]}
    assert by_day["2026-12-05"]["total"] == 0
    assert by_day["2026-12-06"]["counts"]["review"] == 1
    assert by_day["2026-12-08"]["counts"]["allow"] == 1

    # Owner gets important_changes; reviewer gets important_changes = null
    assert data["important_changes"] is not None
    rev_resp = reviewer.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert rev_resp.status_code == 200, rev_resp.text
    assert rev_resp.json()["important_changes"] is None


def test_overview_dates_time_zones_single_day_year_and_before_workspace(person, github, db):
    env = _setup_workspace(person, github, db)
    ws = env["workspace"]
    owner = env["owner"]
    ws_start = datetime(2026, 3, 12, 8, 0, tzinfo=UTC)
    db.update("workspaces", {"created_at": ws_start.isoformat()}, id=ws)

    # 2026-12-10 20:00 UTC is Dec 10 in UTC, Dec 11 03:00 in Asia/Bangkok!
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=20,
        head_sha=_sha(20),
        completed_at=datetime(2026, 12, 10, 20, 0, tzinfo=UTC),
        verdict="allow",
    )

    utc_day = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-12-11", "to": "2026-12-11", "time_zone": "UTC"},
    ).json()
    bkk_day = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-12-11", "to": "2026-12-11", "time_zone": "Asia/Bangkok"},
    ).json()

    assert utc_day["scans"]["total"] == 0
    assert utc_day["range"]["unit"] == "hour"
    assert utc_day["scans"]["previous"] is None
    assert len(utc_day["scans"]["buckets"]) == 24

    assert bkk_day["scans"]["total"] == 1
    assert bkk_day["scans"]["buckets"][3]["counts"]["allow"] == 1

    # One year (365 days -> month)
    year_resp = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-01-01", "to": "2026-12-31", "time_zone": "UTC"},
    )
    assert year_resp.status_code == 200
    year_data = year_resp.json()
    assert year_data["range"]["unit"] == "month"
    assert year_data["range"]["cut_at_workspace_start"] is True
    assert year_data["range"]["effective_from"] == "2026-03-12"
    assert year_data["scans"]["previous"] is None

    # More than 1 year -> 422
    too_long = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2025-01-01", "to": "2026-01-02", "time_zone": "UTC"},
    )
    assert too_long.status_code == 422

    # Before workspace started -> before_workspace_start = true, 0 scans, previous = null
    before = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-02-01", "to": "2026-02-28", "time_zone": "UTC"},
    )
    assert before.status_code == 200
    assert before.json()["range"]["before_workspace_start"] is True
    assert before.json()["scans"]["total"] == 0
    assert before.json()["scans"]["buckets"] == []
    assert before.json()["scans"]["previous"] is None


def test_overview_dates_dst_and_week_from_monday(person, github, db):
    env = _setup_workspace(person, github, db)
    ws = env["workspace"]
    owner = env["owner"]
    ws_start = datetime(2025, 1, 1, 0, 0, tzinfo=UTC)
    db.update("workspaces", {"created_at": ws_start.isoformat()}, id=ws)

    # America/New_York spring forward day 2026-03-08 (23h: 05:00Z .. 2026-03-09 04:00Z)
    # 04:59Z is still Mar 7; 05:00Z is Mar 8 00:00 EST; 2026-03-09 03:59Z is Mar 8 23:59 EDT;
    # 2026-03-09 04:00Z is Mar 9 00:00 EDT.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=30,
        head_sha=_sha(30),
        completed_at=datetime(2026, 3, 8, 4, 59, tzinfo=UTC),
        verdict="block",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=31,
        head_sha=_sha(31),
        completed_at=datetime(2026, 3, 8, 5, 0, tzinfo=UTC),
        verdict="allow",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=32,
        head_sha=_sha(32),
        completed_at=datetime(2026, 3, 9, 3, 59, tzinfo=UTC),
        verdict="review",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=33,
        head_sha=_sha(33),
        completed_at=datetime(2026, 3, 9, 4, 0, tzinfo=UTC),
        verdict="error",
    )

    spring = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-03-08", "to": "2026-03-08", "time_zone": "America/New_York"},
    )
    assert spring.status_code == 200, spring.text
    sdata = spring.json()
    assert sdata["scans"]["total"] == 2
    assert sdata["scans"]["counts"]["allow"] == 1
    assert sdata["scans"]["counts"]["review"] == 1
    assert sdata["scans"]["buckets"][0]["counts"]["allow"] == 1
    assert sdata["scans"]["buckets"][23]["counts"]["review"] == 1

    # America/New_York fall back day 2026-11-01 (25h: 04:00Z .. 2026-11-02 05:00Z)
    # 05:30Z is 01:30 EDT; 06:30Z is 01:30 EST -> both belong to hour 1.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=34,
        head_sha=_sha(34),
        completed_at=datetime(2026, 11, 1, 5, 30, tzinfo=UTC),
        verdict="allow",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=35,
        head_sha=_sha(35),
        completed_at=datetime(2026, 11, 1, 6, 30, tzinfo=UTC),
        verdict="block",
    )
    fall = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-11-01", "to": "2026-11-01", "time_zone": "America/New_York"},
    )
    assert fall.status_code == 200, fall.text
    fdata = fall.json()
    assert fdata["scans"]["total"] == 2
    assert fdata["scans"]["buckets"][1]["total"] == 2
    assert fdata["scans"]["buckets"][1]["counts"]["allow"] == 1
    assert fdata["scans"]["buckets"][1]["counts"]["block"] == 1

    # 37 days (2026-11-04 Wed to 2026-12-10 Thu) -> weekly buckets starting Monday.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=36,
        head_sha=_sha(36),
        completed_at=datetime(2026, 11, 5, 12, 0, tzinfo=UTC),  # Thu in partial first week
        verdict="allow",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=env["repo_id"],
        run_id=37,
        head_sha=_sha(37),
        completed_at=datetime(2026, 11, 9, 12, 0, tzinfo=UTC),  # Mon
        verdict="block",
    )
    weekly = owner.get(
        f"/workspaces/{ws}/overview/dates",
        ws,
        params={"from": "2026-11-04", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert weekly.status_code == 200, weekly.text
    wdata = weekly.json()
    assert wdata["range"]["unit"] == "week"
    assert wdata["scans"]["buckets"][0]["start"] == "2026-11-04"
    assert wdata["scans"]["buckets"][0]["end"] == "2026-11-08"
    assert wdata["scans"]["buckets"][0]["counts"]["allow"] == 1
    assert wdata["scans"]["buckets"][1]["start"] == "2026-11-09"
    assert wdata["scans"]["buckets"][1]["end"] == "2026-11-15"
    assert wdata["scans"]["buckets"][1]["counts"]["block"] == 1


def test_overview_rpcs_are_service_role_only(person, github, db):
    env = _setup_workspace(person, github, db)
    ws = env["workspace"]
    owner = env["owner"]

    r1 = owner.rest.rpc(
        "overview_now",
        {
            "p_workspace_id": ws,
            "p_include_reviews": True,
            "p_include_admin_items": True,
            "p_include_invites": True,
            "p_today": "2026-12-28",
        },
    )
    assert r1.status_code in (401, 403, 404), r1.text

    r2 = owner.rest.rpc(
        "overview_dates",
        {
            "p_workspace_id": ws,
            "p_from": "2026-12-01T00:00:00Z",
            "p_to": "2026-12-02T00:00:00Z",
            "p_time_zone": "UTC",
            "p_unit": "day",
            "p_prev_from": None,
            "p_prev_to": None,
        },
    )
    assert r2.status_code in (401, 403, 404), r2.text
