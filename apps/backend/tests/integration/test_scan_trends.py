"""Integration tests for GET /workspaces/{workspace_id}/scans/trends."""

import subprocess
from datetime import UTC, datetime, timedelta

import pytest

from tests.integration.test_disconnected_repositories import psql_command
from tests.support.fake_github import unique_id

pytestmark = pytest.mark.integration


def _sha(seed: int) -> str:
    return f"{seed:040x}"


def _run_sql(sql: str) -> None:
    res = subprocess.run(
        [*psql_command(), "-v", "ON_ERROR_STOP=1"],
        input=sql,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert res.returncode == 0, res.stderr


def _setup_workspace(person, github, db, *, repos=("skills-repo", "helper-repo")):
    owner = person("TrendsOwner")
    workspace = owner.new_workspace("Northwind Security")
    code = owner.join_code(workspace)["code"]
    sec_admin = person("TrendsAdmin")
    reviewer = person("TrendsReviewer")
    outsider = person("TrendsOutsider")
    outsider_ws = outsider.new_workspace("Other Workspace")
    for joiner in (sec_admin, reviewer):
        assert joiner.join(code).status_code == 200
    sec_row = owner.membership_in(workspace, sec_admin)["id"]
    assert (
        owner.members("set-role", workspace, memberId=sec_row, role="security_admin").status_code
        == 200
    )

    repo_ids: dict[str, str] = {}
    conn_ids: dict[str, str] = {}
    installation = github.install(*repos, owned=True)
    owner.connect(workspace, installation)
    for row in db.select("repositories", workspace_id=workspace):
        repo_ids[row["name"]] = row["id"]
        conn_ids[row["name"]] = row["connection_id"]

    other_install = github.install("other-secret-repo", owned=True)
    outsider.connect(outsider_ws, other_install)
    other_repo_id = db.select("repositories", workspace_id=outsider_ws)[0]["id"]
    other_conn_id = db.select("repositories", workspace_id=outsider_ws)[0]["connection_id"]

    ws_start = datetime(2026, 3, 12, 8, 0, tzinfo=UTC)
    db.update("workspaces", {"created_at": ws_start.isoformat()}, id=workspace)
    db.update("workspaces", {"created_at": ws_start.isoformat()}, id=outsider_ws)

    return {
        "workspace": workspace,
        "owner": owner,
        "admin": sec_admin,
        "reviewer": reviewer,
        "outsider": outsider,
        "outsider_ws": outsider_ws,
        "repo_ids": repo_ids,
        "conn_ids": conn_ids,
        "other_repo_id": other_repo_id,
        "other_conn_id": other_conn_id,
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
    severity_counts: dict | None = None,
    category_counts: dict | None = None,
    finding_count_total: int | None = None,
    workflow_path: str = ".github/workflows/skillscan.yml",
):
    row = {
        "workspace_id": workspace_id,
        "repository_id": repository_id,
        "provider_run_id": run_id,
        "run_attempt": run_attempt,
        "pr_number": pr_number,
        "head_sha": head_sha,
        "event_name": "pull_request",
        "workflow_path": workflow_path,
        "source": "github_actions",
        "authority": authority,
        "advisory_reason": advisory_reason,
        "status": status,
        "verdict": verdict,
        "severity_counts": severity_counts or {},
        "category_counts": category_counts or {},
        "finding_count_total": finding_count_total,
        "completed_at": completed_at.isoformat() if completed_at else None,
        "is_current_trusted": False,
    }
    response = db.insert("scan_runs", row)
    assert response.status_code in (200, 201), response.text
    return response.json()[0]


def _import_review_scan(
    db,
    *,
    workspace_id: str,
    repository_id: str,
    connection_id: str,
    run_id: int,
    pr_num: int,
    created_at: datetime,
    workflow_path: str | None = None,
):
    wf = workflow_path or f".github/workflows/r{run_id}.yml"
    resp = db.rpc(
        "store_scan_attempt",
        {
            "p_connection_id": connection_id,
            "p_files": [],
            "p_findings": [],
            "p_run": {
                "workspace_id": workspace_id,
                "repository_id": repository_id,
                "provider_run_id": run_id,
                "run_attempt": 1,
                "pr_number": pr_num,
                "head_sha": _sha(run_id),
                "event_name": "pull_request",
                "workflow_path": wf,
                "source": "webhook",
                "authority": "trusted",
                "advisory_reason": None,
                "status": "completed",
                "verdict": "review",
                "content_hash": f"{run_id:064x}",
                "policy_version": "1",
                "severity_counts": {"medium": 1},
                "category_counts": {"prompt-injection": 1},
                "scanner_version": "1.4.0",
                "rulepack_version": "1",
                "completed_at": created_at.isoformat(),
            },
        },
    )
    assert resp.is_success, resp.text
    assert db.insert(
        "scan_pull_authors",
        {"repository_id": repository_id, "pr_number": pr_num, "author_id": 9000},
    ).is_success
    _run_sql(
        f"update public.scan_reviews set created_at = '{created_at.isoformat()}' "
        f"where workspace_id = '{workspace_id}' and repository_id = '{repository_id}' "
        f"and pr_number = {pr_num};"
    )
    rows = db.select(
        "scan_reviews",
        workspace_id=workspace_id,
        repository_id=repository_id,
        pr_number=pr_num,
    )
    assert rows
    return rows[0]


def test_scan_trends_roles_isolation_dedup_and_findings(person, github, db):
    env = _setup_workspace(person, github, db)
    ws = env["workspace"]
    repo1 = env["repo_ids"]["skills-repo"]
    repo2 = env["repo_ids"]["helper-repo"]
    other_ws = env["outsider_ws"]
    other_repo = env["other_repo_id"]

    # Another workspace's scan must never leak in, even when filtered by its repository_id.
    _insert_scan(
        db,
        workspace_id=other_ws,
        repository_id=other_repo,
        run_id=999,
        head_sha=_sha(999),
        completed_at=datetime(2026, 12, 10, 12, 0, tzinfo=UTC),
        verdict="block",
        severity_counts={"critical": 9},
        category_counts={"data-exfiltration": 9},
        finding_count_total=9,
    )

    # Old commit outside range (not counted in current period; counted in previous period).
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo1,
        run_id=1,
        head_sha=_sha(1),
        completed_at=datetime(2026, 11, 25, 12, 0, tzinfo=UTC),
        verdict="block",
        severity_counts={"high": 2},
        category_counts={"prompt-injection": 2, "hidden-instructions": 1, "scanner": 2},
        finding_count_total=3,
    )

    # Commit scanned twice: block on Dec 5, then allow on Dec 8 -> counts ONCE on Dec 8 as allow.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo1,
        run_id=2,
        head_sha=_sha(2),
        completed_at=datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
        verdict="block",
        severity_counts={"critical": 4},
        category_counts={"dangerous-command": 4},
        finding_count_total=4,
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo1,
        run_id=3,
        head_sha=_sha(2),
        completed_at=datetime(2026, 12, 8, 15, 0, tzinfo=UTC),
        verdict="allow",
        severity_counts={"low": 1},
        category_counts={"prompt-injection": 1, "scanner": 1},
        finding_count_total=1,
    )

    # Result without findings on repo2.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo2,
        run_id=4,
        head_sha=_sha(4),
        completed_at=datetime(2026, 12, 9, 10, 0, tzinfo=UTC),
        verdict="nothing_to_scan",
        severity_counts={},
        category_counts={},
        finding_count_total=0,
    )

    # Pending scan ignored.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo1,
        run_id=5,
        head_sha=_sha(5),
        completed_at=None,
        status="pending",
        verdict=None,
    )

    # Advisory scan does not overwrite trusted; counted in untrusted_count.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo1,
        run_id=6,
        head_sha=_sha(6),
        completed_at=datetime(2026, 12, 6, 9, 0, tzinfo=UTC),
        verdict="review",
        severity_counts={"high": 1, "medium": 2},
        category_counts={"prompt-injection": 2, "excessive-permission": 1},
        finding_count_total=3,
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo1,
        run_id=7,
        head_sha=_sha(6),
        completed_at=datetime(2026, 12, 7, 9, 0, tzinfo=UTC),
        verdict="allow",
        authority="advisory",
        advisory_reason="workflow_changed",
        severity_counts={},
        category_counts={"data-exfiltration": 5},
    )

    params = {"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"}
    owner_resp = env["owner"].get(f"/workspaces/{ws}/scans/trends", ws, params=params)
    assert owner_resp.status_code == 200, owner_resp.text
    data = owner_resp.json()

    assert data["range"]["days"] == 10
    assert data["range"]["unit"] == "day"
    assert data["range"]["previous"] == {"from": "2026-11-21", "to": "2026-11-30"}
    assert data["results"]["total"] == 3
    assert data["results"]["counts"] == {
        "allow": 1,
        "review": 1,
        "block": 0,
        "error": 0,
        "nothing_to_scan": 1,
    }
    assert data["results"]["untrusted_count"] == 1
    assert data["results"]["previous"]["total"] == 1
    assert data["results"]["previous"]["counts"]["block"] == 1
    assert len(data["results"]["recent"]) == 3

    by_day = {b["start"]: b for b in data["results"]["buckets"]}
    assert by_day["2026-12-05"]["total"] == 0
    assert by_day["2026-12-06"]["counts"]["review"] == 1
    assert by_day["2026-12-08"]["counts"]["allow"] == 1
    assert by_day["2026-12-09"]["counts"]["nothing_to_scan"] == 1

    # Severity reflects only the latest trusted result per commit (run 3: low=1, run 4: 0, run 6: high=1, medium=2).
    assert data["severity"]["total"] == 4
    assert data["severity"]["counts"] == {
        "critical": 0,
        "high": 1,
        "medium": 2,
        "low": 1,
        "info": 0,
    }
    assert data["severity"]["previous"] == {
        "from": "2026-11-21",
        "to": "2026-11-30",
        "total": 2,
        "counts": {"critical": 0, "high": 2, "medium": 0, "low": 0, "info": 0},
    }

    # Risk types ignore 'scanner' even when above 0, replaced commits ("dangerous-command"),
    # and advisory scans ("data-exfiltration").
    risk_by_key = {item["key"]: item for item in data["risk_types"]["items"]}
    assert set(risk_by_key) == {"prompt-injection", "excessive-permission", "hidden-instructions"}
    assert "scanner" not in risk_by_key
    for bucket in data["risk_types"]["buckets"]:
        assert "scanner" not in bucket["counts"]
    assert risk_by_key["prompt-injection"] == {
        "key": "prompt-injection",
        "count": 2,
        "finding_count": 3,
        "previous_count": 1,
        "previous_finding_count": 2,
    }
    assert risk_by_key["excessive-permission"] == {
        "key": "excessive-permission",
        "count": 1,
        "finding_count": 1,
        "previous_count": 0,
        "previous_finding_count": 0,
    }
    assert risk_by_key["hidden-instructions"] == {
        "key": "hidden-instructions",
        "count": 0,
        "finding_count": 0,
        "previous_count": 1,
        "previous_finding_count": 1,
    }
    rt_by_day = {b["start"]: b for b in data["risk_types"]["buckets"]}
    assert rt_by_day["2026-12-06"]["counts"] == {"prompt-injection": 1, "excessive-permission": 1}
    assert rt_by_day["2026-12-08"]["counts"] == {"prompt-injection": 1}
    assert rt_by_day["2026-12-09"]["counts"] == {}

    # By repository lists both repos sorted by total desc.
    assert [r["repository_id"] for r in data["repositories"]] == [repo1, repo2]
    assert data["repositories"][0]["total"] == 2
    assert data["repositories"][0]["disconnected"] is False
    assert data["repositories"][1]["total"] == 1

    # Owner and security_admin receive reviews; reviewer gets reviews = None.
    assert data["reviews"] is not None
    admin_resp = env["admin"].get(f"/workspaces/{ws}/scans/trends", ws, params=params)
    assert admin_resp.status_code == 200, admin_resp.text
    assert admin_resp.json()["reviews"] is not None

    reviewer_resp = env["reviewer"].get(f"/workspaces/{ws}/scans/trends", ws, params=params)
    assert reviewer_resp.status_code == 200, reviewer_resp.text
    assert reviewer_resp.json()["reviews"] is None
    assert reviewer_resp.json()["results"]["total"] == 3

    # Non-member refused.
    outsider_resp = env["outsider"].get(f"/workspaces/{ws}/scans/trends", ws, params=params)
    assert outsider_resp.status_code == 403

    # Filtering by another workspace's repository_id never leaks its numbers.
    cross_resp = env["owner"].get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={**params, "repository_id": other_repo},
    )
    assert cross_resp.status_code == 200, cross_resp.text
    assert cross_resp.json()["results"]["total"] == 0
    assert cross_resp.json()["repositories"] == []
    assert cross_resp.json()["risk_types"]["items"] == []

    # Filtering by own repo1 + other workspace's repo returns only repo1's numbers.
    mixed_resp = env["owner"].get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={**params, "repository_id": [repo1, other_repo]},
    )
    assert mixed_resp.status_code == 200, mixed_resp.text
    assert mixed_resp.json()["results"]["total"] == 2
    assert [r["repository_id"] for r in mixed_resp.json()["repositories"]] == [repo1]


def test_scan_trends_changed_decision_and_median_wait(person, github, db):
    env = _setup_workspace(person, github, db, repos=("skills-repo",))
    ws = env["workspace"]
    repo = env["repo_ids"]["skills-repo"]
    conn = env["conn_ids"]["skills-repo"]
    owner = env["owner"]
    # Marking safe needs a linked GitHub account that is not the pull request author's.
    assert db.insert(
        "github_user_links",
        {
            "user_id": owner.id,
            "github_user_id": unique_id(),
            "github_login": "trends-owner",
            "access_token": "sealed",
        },
    ).is_success

    started_1 = datetime(2026, 12, 3, 10, 0, tzinfo=UTC)
    started_2 = datetime(2026, 12, 4, 10, 0, tzinfo=UTC)
    started_3 = datetime(2026, 12, 5, 10, 0, tzinfo=UTC)
    started_4 = datetime(2026, 12, 6, 10, 0, tzinfo=UTC)

    # Review 1: decided safe after 2 hours, then CHANGED to risky 3 days later.
    r1 = _import_review_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        connection_id=conn,
        run_id=101,
        pr_num=101,
        created_at=started_1,
    )
    decide_1 = owner.put(
        f"/workspaces/{ws}/scan-reviews/{r1['id']}/decision",
        ws,
        json={
            "decision": "safe",
            "risk_type_keys": [],
            "severity": "low",
            "reason": "Looks harmless initially.",
            "revision": 0,
            "scan_run_id": r1["scan_run_id"],
        },
    )
    assert decide_1.status_code == 200, decide_1.text
    first_decided_1 = started_1 + timedelta(hours=2)
    _run_sql(
        f"update public.scan_review_events set created_at = '{first_decided_1.isoformat()}' "
        f"where review_id = '{r1['id']}' and kind = 'completed';"
    )
    edit_1 = owner.put(
        f"/workspaces/{ws}/scan-reviews/{r1['id']}/decision",
        ws,
        json={
            "decision": "risky",
            "risk_type_keys": ["prompt-injection"],
            "severity": "high",
            "reason": "Changed after closer look.",
            "revision": 1,
            "scan_run_id": r1["scan_run_id"],
        },
    )
    assert edit_1.status_code == 200, edit_1.text
    edited_at_1 = started_1 + timedelta(days=3)
    _run_sql(
        f"update public.scan_reviews set decided_at = '{edited_at_1.isoformat()}' "
        f"where id = '{r1['id']}';"
    )

    # Review 2: decided safe after 6 hours.
    r2 = _import_review_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        connection_id=conn,
        run_id=102,
        pr_num=102,
        created_at=started_2,
    )
    decide_2 = owner.put(
        f"/workspaces/{ws}/scan-reviews/{r2['id']}/decision",
        ws,
        json={
            "decision": "safe",
            "risk_type_keys": [],
            "severity": "low",
            "reason": "All fine.",
            "revision": 0,
            "scan_run_id": r2["scan_run_id"],
        },
    )
    assert decide_2.status_code == 200, decide_2.text
    first_decided_2 = started_2 + timedelta(hours=6)
    _run_sql(
        f"update public.scan_review_events set created_at = '{first_decided_2.isoformat()}' "
        f"where review_id = '{r2['id']}' and kind = 'completed';"
        f"update public.scan_reviews set decided_at = '{first_decided_2.isoformat()}' "
        f"where id = '{r2['id']}';"
    )

    # Review 3: still open.
    _import_review_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        connection_id=conn,
        run_id=103,
        pr_num=103,
        created_at=started_3,
    )

    # Review 4: superseded while undecided -> must NOT be counted.
    r4 = _import_review_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        connection_id=conn,
        run_id=104,
        pr_num=104,
        created_at=started_4,
    )
    _run_sql(
        f"update public.scan_reviews set superseded_at = '{(started_4 + timedelta(hours=1)).isoformat()}' "
        f"where id = '{r4['id']}';"
    )

    # Another workspace's review must never leak.
    _import_review_scan(
        db,
        workspace_id=env["outsider_ws"],
        repository_id=env["other_repo_id"],
        connection_id=env["other_conn_id"],
        run_id=990,
        pr_num=990,
        created_at=started_3,
    )

    resp = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert resp.status_code == 200, resp.text
    rev = resp.json()["reviews"]

    assert rev["total"] == 3
    assert rev["counts"] == {"safe": 1, "open": 1, "risky": 1}
    # Median of 2h (7200s) and 6h (21600s) is 4h (14400s) — uses first completion, not later edit!
    assert rev["median_wait_seconds"] == 14400

    by_day = {b["start"]: b for b in rev["buckets"]}
    assert by_day["2026-12-03"]["counts"] == {"safe": 0, "open": 0, "risky": 1}
    assert by_day["2026-12-04"]["counts"] == {"safe": 1, "open": 0, "risky": 0}
    assert by_day["2026-12-05"]["counts"] == {"safe": 0, "open": 1, "risky": 0}
    assert by_day["2026-12-06"]["total"] == 0

    # No personal identifiers (display name, email, user id) leak into reviews payload.
    raw_text = resp.text
    assert owner.email not in raw_text
    assert owner.id not in raw_text


def test_scan_trends_disconnected_repo_still_counted(person, github, db):
    env = _setup_workspace(person, github, db, repos=("skills-repo",))
    ws = env["workspace"]
    repo = env["repo_ids"]["skills-repo"]

    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=50,
        head_sha=_sha(50),
        completed_at=datetime(2026, 12, 10, 12, 0, tzinfo=UTC),
        verdict="block",
        severity_counts={"high": 3},
        category_counts={"data-exfiltration": 3},
    )
    # Disconnect the repository without deleting history.
    _run_sql(
        f"update public.repositories set connection_id = null, is_linked = false, "
        f"disconnected_at = '2026-12-11T00:00:00Z', disconnected_reason = 'repository_removed' "
        f"where id = '{repo}';"
    )

    resp = env["owner"].get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["results"]["total"] == 1
    assert data["repositories"] == [
        {
            "repository_id": repo,
            "repository_name": "skills-repo",
            "disconnected": True,
            "total": 1,
            "counts": {
                "allow": 0,
                "review": 0,
                "block": 1,
                "error": 0,
                "nothing_to_scan": 0,
            },
        }
    ]


def test_scan_trends_one_day_year_dst_and_empty(person, github, db):
    env = _setup_workspace(person, github, db, repos=("skills-repo",))
    ws = env["workspace"]
    repo = env["repo_ids"]["skills-repo"]
    owner = env["owner"]

    # Move workspace start earlier so 2026 DST tests are inside workspace lifetime.
    db.update("workspaces", {"created_at": datetime(2025, 1, 1, tzinfo=UTC).isoformat()}, id=ws)

    # Empty range returns zeros and empty lists.
    empty = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-06-01", "to": "2026-06-05", "time_zone": "UTC"},
    )
    assert empty.status_code == 200, empty.text
    edata = empty.json()
    assert edata["results"]["total"] == 0
    assert edata["severity"]["total"] == 0
    assert edata["risk_types"]["items"] == []
    assert edata["repositories"] == []
    assert edata["reviews"]["total"] == 0
    assert edata["reviews"]["median_wait_seconds"] is None

    # Before workspace start.
    before = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2024-11-01", "to": "2024-11-30", "time_zone": "UTC"},
    )
    assert before.status_code == 200, before.text
    bdata = before.json()
    assert bdata["range"]["before_workspace_start"] is True
    assert bdata["results"]["buckets"] == []
    assert bdata["results"]["previous"] is None
    assert bdata["severity"]["buckets"] == []
    assert bdata["severity"]["previous"] is None
    assert bdata["reviews"]["buckets"] == []

    # One day (America/New_York spring forward 2026-03-08: 23h from 05:00Z to Mar 9 04:00Z).
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=30,
        head_sha=_sha(30),
        completed_at=datetime(2026, 3, 8, 4, 59, tzinfo=UTC),
        verdict="block",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=31,
        head_sha=_sha(31),
        completed_at=datetime(2026, 3, 8, 5, 0, tzinfo=UTC),
        verdict="allow",
        severity_counts={"low": 1},
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=32,
        head_sha=_sha(32),
        completed_at=datetime(2026, 3, 9, 3, 59, tzinfo=UTC),
        verdict="review",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=33,
        head_sha=_sha(33),
        completed_at=datetime(2026, 3, 9, 4, 0, tzinfo=UTC),
        verdict="error",
    )

    spring = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-03-08", "to": "2026-03-08", "time_zone": "America/New_York"},
    )
    assert spring.status_code == 200, spring.text
    sdata = spring.json()
    assert sdata["range"]["unit"] == "hour"
    assert sdata["results"]["previous"] is None
    assert len(sdata["results"]["buckets"]) == 24
    assert sdata["results"]["total"] == 2
    assert sdata["results"]["buckets"][0]["counts"]["allow"] == 1
    assert sdata["results"]["buckets"][23]["counts"]["review"] == 1
    assert sdata["severity"]["buckets"][0]["counts"]["low"] == 1

    # Fall back day 2026-11-01 (25h): 05:30Z (01:30 EDT) and 06:30Z (01:30 EST) both land in hour 1.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=34,
        head_sha=_sha(34),
        completed_at=datetime(2026, 11, 1, 5, 30, tzinfo=UTC),
        verdict="allow",
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=35,
        head_sha=_sha(35),
        completed_at=datetime(2026, 11, 1, 6, 30, tzinfo=UTC),
        verdict="block",
    )
    fall = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-11-01", "to": "2026-11-01", "time_zone": "America/New_York"},
    )
    assert fall.status_code == 200, fall.text
    fdata = fall.json()
    assert fdata["results"]["total"] == 2
    assert fdata["results"]["buckets"][1]["total"] == 2

    # Full year (365 days -> month) and >366 days -> 422.
    year = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-01-01", "to": "2026-12-31", "time_zone": "UTC"},
    )
    assert year.status_code == 200, year.text
    ydata = year.json()
    assert ydata["range"]["unit"] == "month"
    assert len(ydata["results"]["buckets"]) == 12
    assert ydata["results"]["total"] == 6

    too_long = owner.get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2025-01-01", "to": "2026-01-02", "time_zone": "UTC"},
    )
    assert too_long.status_code == 422


def test_scan_trends_rpc_is_service_role_only(person, github, db):
    env = _setup_workspace(person, github, db, repos=("skills-repo",))
    ws = env["workspace"]
    resp = env["owner"].rest.rpc(
        "scan_trends",
        {
            "p_workspace_id": ws,
            "p_from": "2026-12-01T00:00:00Z",
            "p_to": "2026-12-02T00:00:00Z",
            "p_time_zone": "UTC",
            "p_unit": "day",
            "p_prev_from": None,
            "p_prev_to": None,
            "p_repository_ids": None,
            "p_include_reviews": True,
        },
    )
    assert resp.status_code in (401, 403, 404), resp.text


def test_scan_trends_risk_type_buckets_match_capped_items(person, github, db):
    env = _setup_workspace(person, github, db, repos=("skills-repo",))
    ws = env["workspace"]
    repo = env["repo_ids"]["skills-repo"]

    # Insert 55 distinct categories (each with equal scan/finding count = 1, sorted alphabetically)
    # plus 'scanner' > 0. Items cap at 50 (cat-01..cat-50); cat-51..cat-55 and 'scanner' must be
    # absent from both items and buckets.
    categories = {f"cat-{i:02d}": 1 for i in range(1, 56)}
    categories["scanner"] = 3
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=700,
        head_sha=_sha(700),
        completed_at=datetime(2026, 12, 5, 12, 0, tzinfo=UTC),
        verdict="review",
        severity_counts={"medium": 1},
        category_counts=categories,
        finding_count_total=58,
    )

    resp = env["owner"].get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert resp.status_code == 200, resp.text
    risk_types = resp.json()["risk_types"]

    assert len(risk_types["items"]) == 50
    item_keys = {item["key"] for item in risk_types["items"]}
    assert item_keys == {f"cat-{i:02d}" for i in range(1, 51)}
    assert "scanner" not in item_keys

    by_day = {b["start"]: b["counts"] for b in risk_types["buckets"]}
    assert set(by_day["2026-12-05"]) == item_keys
    for bucket_counts in by_day.values():
        assert set(bucket_counts) <= item_keys
        assert "scanner" not in bucket_counts


def test_scan_trends_counts_scan_again_reruns_once(person, github, db):
    env = _setup_workspace(person, github, db, repos=("skills-repo",))
    ws = env["workspace"]
    repo = env["repo_ids"]["skills-repo"]

    # Same workflow run (provider_run_id=800) and commit re-run via "Scan again":
    # attempt 1 finished as block on Dec 4; attempt 2 finished as allow on Dec 7;
    # attempt 3 is still pending. The commit must count ONCE on Dec 7 as allow.
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=800,
        run_attempt=1,
        head_sha=_sha(800),
        completed_at=datetime(2026, 12, 4, 10, 0, tzinfo=UTC),
        verdict="block",
        severity_counts={"critical": 2},
        category_counts={"dangerous-command": 2},
        finding_count_total=2,
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=800,
        run_attempt=2,
        head_sha=_sha(800),
        completed_at=datetime(2026, 12, 7, 15, 0, tzinfo=UTC),
        verdict="allow",
        severity_counts={"low": 1},
        category_counts={"prompt-injection": 1},
        finding_count_total=1,
    )
    _insert_scan(
        db,
        workspace_id=ws,
        repository_id=repo,
        run_id=800,
        run_attempt=3,
        head_sha=_sha(800),
        completed_at=None,
        status="pending",
        verdict=None,
    )

    resp = env["owner"].get(
        f"/workspaces/{ws}/scans/trends",
        ws,
        params={"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["results"]["total"] == 1
    assert data["results"]["counts"] == {
        "allow": 1,
        "review": 0,
        "block": 0,
        "error": 0,
        "nothing_to_scan": 0,
    }
    by_day = {b["start"]: b for b in data["results"]["buckets"]}
    assert by_day["2026-12-04"]["total"] == 0
    assert by_day["2026-12-07"]["counts"]["allow"] == 1

    assert data["severity"]["total"] == 1
    assert data["severity"]["counts"] == {
        "critical": 0,
        "high": 0,
        "medium": 0,
        "low": 1,
        "info": 0,
    }
    assert [item["key"] for item in data["risk_types"]["items"]] == ["prompt-injection"]
