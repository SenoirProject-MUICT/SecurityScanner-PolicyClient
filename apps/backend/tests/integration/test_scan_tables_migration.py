"""Exercise the scanner migration through PostgREST with real workspace roles."""

import uuid
from datetime import UTC, datetime

import pytest


def insert(db, table, values):
    response = db.insert(table, values)
    assert response.status_code == 201, response.text
    return response.json()[0]


def repository(db, workspace):
    provider_id = uuid.uuid4().int >> 66
    connection = insert(
        db,
        "repository_connections",
        {
            "workspace_id": workspace,
            "provider": "github",
            "installation_id": provider_id,
            "account_login": "scanner-test",
            "account_type": "Organization",
        },
    )
    return insert(
        db,
        "repositories",
        {
            "workspace_id": workspace,
            "connection_id": connection["id"],
            "provider": "github",
            "provider_repository_id": provider_id,
            "owner": "scanner-test",
            "name": "repo",
            "full_name": "scanner-test/repo",
            "html_url": "https://github.com/scanner-test/repo",
        },
    )["id"]


@pytest.fixture
def scanner_workspace(db, person):
    owner = person("Owner")
    reviewer = person("Reviewer")
    admin = person("Admin")
    outsider = person("Outsider")
    workspace = owner.new_workspace()
    other_workspace = outsider.new_workspace()
    for user, role in ((reviewer, "reviewer"), (admin, "security_admin")):
        insert(
            db,
            "workspace_memberships",
            {
                "workspace_id": workspace,
                "user_id": user.id,
                "email": user.email,
                "role": role,
                "status": "active",
            },
        )
    return (
        owner,
        reviewer,
        admin,
        outsider,
        workspace,
        other_workspace,
        repository(db, workspace),
        repository(db, other_workspace),
    )


def test_scan_rows_are_workspace_scoped_and_service_written(db, anon, scanner_workspace):
    owner, reviewer, admin, outsider, workspace, other_workspace, repo, other_repo = (
        scanner_workspace
    )
    payload = {
        "workspace_id": workspace,
        "repository_id": repo,
        "provider_run_id": 12,
        "run_attempt": 1,
        "head_sha": "a" * 40,
        "event_name": "pull_request",
        "workflow_path": ".github/workflows/skillscan.yml",
        "source": "workflow_run",
        "authority": "trusted",
    }
    run = insert(db, "scan_runs", payload)
    assert db.insert("scan_runs", payload).json()["code"] == "23505"
    insert(db, "scan_runs", {**payload, "run_attempt": 2})
    assert (
        db.insert("scan_runs", {**payload, "repository_id": other_repo}).json()["code"] == "23503"
    )
    foreign = insert(
        db, "scan_runs", {**payload, "workspace_id": other_workspace, "repository_id": other_repo}
    )
    assert (
        db.insert("scan_runs", {**payload, "run_attempt": 3, "authority": "advisory"}).json()[
            "code"
        ]
        == "23514"
    )
    insert(
        db,
        "scan_runs",
        {**payload, "run_attempt": 3, "authority": "advisory", "advisory_reason": "fork"},
    )

    file = {"path": "SKILL.md", "sha256": "b" * 64}
    finding = {
        "path": "SKILL.md",
        "line_start": 1,
        "line_end": 2,
        "rule_id": "TEST-001",
        "severity": "high",
        "message": "Scanner output",
        "evidence": "example",
    }
    rows = [("scan_runs", run, {**payload, "run_attempt": 4})]
    for table, values in (("scan_files", file), ("scan_findings", finding)):
        row = insert(db, table, {**values, "scan_run_id": run["id"]})
        insert(db, table, {**values, "scan_run_id": foreign["id"]})
        rows.append((table, row, {**values, "scan_run_id": run["id"]}))

    for table, row, new in rows:
        for member in (owner, reviewer, admin):
            assert member.rest.select(table, id=row["id"]) == [row]
            assert member.rest.insert(table, new).json()["code"] == "42501"
            assert (
                member.rest.update(table, {"id": row["id"]}, id=row["id"]).json()["code"] == "42501"
            )
            assert member.rest.delete(table, id=row["id"]).json()["code"] == "42501"
        assert outsider.rest.select(table, id=row["id"]) == []
        assert not anon.http.get(table).is_success


def test_scanner_settings_and_version_catalog_have_distinct_write_permissions(
    db, anon, scanner_workspace
):
    owner, reviewer, admin, outsider, _, _, repo, other_repo = scanner_workspace
    table = "repository_scanner_settings"
    version = f"test-{uuid.uuid4().hex}"
    catalog = "scanner_versions"
    insert(db, catalog, {"version": version, "pinned_sha": "a" * 40, "is_default": True})
    duplicate = {"version": version + "-next", "pinned_sha": "b" * 40, "is_default": True}
    try:
        assert db.insert(catalog, duplicate).json()["code"] == "23505"
        assert reviewer.rest.select(catalog, order="version", version=version)[0]["is_default"]
        assert (
            owner.rest.insert(catalog, {**duplicate, "is_default": False}).json()["code"] == "42501"
        )
        assert not anon.http.get(catalog).is_success

        settings = insert(owner.rest, table, {"repository_id": repo, "scanner_version": version})
        assert settings["trust_default_branch_only"]
        assert reviewer.rest.select(table, order="repository_id", repository_id=repo) == [settings]
        assert outsider.rest.select(table, order="repository_id", repository_id=repo) == []
        assert (
            reviewer.rest.update(table, {"check_name": "changed"}, repository_id=repo).json() == []
        )
        assert owner.rest.insert(table, {"repository_id": other_repo}).json()["code"] == "42501"

        updated = admin.rest.update(table, {"check_name": "custom"}, repository_id=repo)
        assert updated.json()[0]["check_name"] == "custom"
        assert (
            admin.rest.update(table, {"detected_status": "active"}, repository_id=repo).json()[
                "code"
            ]
            == "42501"
        )
        assert (
            db.update(table, {"detected_status": "active"}, repository_id=repo).json()[0][
                "detected_status"
            ]
            == "active"
        )
    finally:
        db.delete(table, repository_id=repo)
        db.delete(catalog, version=version)


def test_repository_transfer_discards_previous_workspace_scanner_data(db, scanner_workspace):
    owner, _, _, outsider, workspace, other_workspace, repo, other_repo = scanner_workspace
    destination = db.select("repositories", id=other_repo)[0]
    request = insert(
        db,
        "merge_requests",
        {
            "workspace_id": workspace,
            "repository_id": repo,
            "provider": "github",
            "provider_request_id": 42,
            "number": 42,
            "title": "Change a skill",
            "html_url": "https://github.com/scanner-test/repo/pull/42",
            "state": "open",
            "provider_created_at": "2026-12-21T00:00:00Z",
            "provider_updated_at": "2026-12-21T00:00:00Z",
        },
    )
    run = insert(
        db,
        "scan_runs",
        {
            "workspace_id": workspace,
            "repository_id": repo,
            "merge_request_id": request["id"],
            "provider_run_id": 42,
            "run_attempt": 1,
            "head_sha": "a" * 40,
            "event_name": "pull_request",
            "workflow_path": ".github/workflows/skillscan.yml",
            "source": "workflow_run",
            "authority": "trusted",
        },
    )
    insert(db, "scan_files", {"scan_run_id": run["id"], "path": "SKILL.md", "sha256": "b" * 64})
    insert(
        owner.rest,
        "repository_scanner_settings",
        {"repository_id": repo, "trust_default_branch_only": False},
    )

    updated = db.update(
        "repositories",
        {"workspace_id": other_workspace, "connection_id": destination["connection_id"]},
        id=repo,
    )
    assert updated.is_success, updated.text
    assert updated.json()[0]["workspace_id"] == other_workspace
    assert db.select("scan_runs", repository_id=repo) == []
    assert db.select("scan_files", scan_run_id=run["id"]) == []
    assert db.select("repository_scanner_settings", order="repository_id", repository_id=repo) == []
    settings = insert(outsider.rest, "repository_scanner_settings", {"repository_id": repo})
    assert settings["trust_default_branch_only"]


def test_scan_attempts_and_workspace_read_api(db, scanner_workspace):
    _, reviewer, _, outsider, workspace, other_workspace, repo, other_repo = scanner_workspace
    repo_row = db.select("repositories", id=repo)[0]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success
    pr = insert(
        db,
        "merge_requests",
        {
            "workspace_id": workspace,
            "repository_id": repo,
            "provider": "github",
            "provider_request_id": 123,
            "number": 7,
            "title": "Scanner test",
            "state": "open",
            "html_url": "https://github.com/scanner-test/repo/pull/7",
            "head_sha": "a" * 40,
            "provider_created_at": "2026-12-21T02:00:00Z",
            "provider_updated_at": "2026-12-21T02:00:00Z",
        },
    )
    payload = {
        "workspace_id": workspace,
        "repository_id": repo,
        "provider_run_id": 77,
        "run_attempt": 1,
        "pr_number": 7,
        "head_sha": "a" * 40,
        "event_name": "pull_request",
        "workflow_path": ".github/workflows/skillscan.yml",
        "source": "webhook",
        "authority": "trusted",
        "status": "pending",
    }

    def store(values, *, with_findings=False):
        args = {
            "p_run": {**payload, **values},
            "p_connection_id": repo_row["connection_id"],
            "p_files": [{"path": "SKILL.md", "sha256": "c" * 64}] if with_findings else [],
            "p_findings": [
                {
                    "path": "SKILL.md",
                    "line_start": 1,
                    "line_end": 2,
                    "rule_id": "PI-011",
                    "severity": "high",
                    "message": "<b>plain text</b>",
                    "truncated": False,
                }
            ]
            if with_findings
            else [],
        }
        response = db.http.post("rpc/store_scan_attempt", json=args)
        assert response.is_success, response.text
        assert (
            reviewer.rest.http.post("rpc/store_scan_attempt", json=args).json()["code"] == "42501"
        )

    claim = {"p_workspace_id": workspace, "p_repository_id": repo, "p_head_sha": "a" * 40}
    assert db.http.post("rpc/claim_pr_scan_reconciliation", json=claim).json() is True
    assert db.http.post("rpc/claim_pr_scan_reconciliation", json=claim).json() is False
    assert (
        reviewer.rest.http.post("rpc/claim_pr_scan_reconciliation", json=claim).json()["code"]
        == "42501"
    )

    # The reconciler's retry filter carries a '+00:00' timestamp; quoted, PostgREST must accept it.
    now = datetime.now(UTC).isoformat()
    trusted = db.http.get(
        "scan_runs",
        params={
            "select": "id",
            "repository_id": f"eq.{repo}",
            "or": f'(record_retry_until.is.null,record_retry_until.lte."{now}")',
        },
    )
    assert trusted.is_success, trusted.text

    store({})
    pr_path = f"/review-requests/{pr['id']}/scans"
    repo_path = f"/repositories/{repo}/scans"
    assert reviewer.get(pr_path, workspace).json()[0]["status"] == "scanning"
    store({"status": "completed", "verdict": "allow", "completed_at": "2026-12-21T02:30:00Z"})
    completed = {
        "status": "completed",
        "verdict": "review",
        "run_attempt": 2,
        "completed_at": "2026-12-21T02:34:00Z",
        "record": {"verdict": "review"},
    }
    store(completed, with_findings=True)
    store(completed, with_findings=True)
    store({"run_attempt": 2})
    rows = {row["run_attempt"]: row for row in reviewer.get(repo_path, workspace).json()}
    assert len(rows) == 2
    assert rows[1]["superseded_at"] and rows[2]["superseded_at"] is None
    scan_id = rows[2]["id"]
    assert rows[2]["verdict"] == "review"
    assert (
        reviewer.get(f"/scans/{scan_id}/findings", workspace).json()[0]["message"]
        == "<b>plain text</b>"
    )
    assert len(reviewer.get(f"/scans/{scan_id}/findings", workspace).json()) == 1
    assert reviewer.get(f"/scans/{scan_id}/files", workspace).json() == [
        {"path": "SKILL.md", "sha256": "c" * 64}
    ]
    assert outsider.get(pr_path, workspace).status_code == 403
    assert outsider.get(repo_path, workspace).status_code == 403
    assert outsider.get(f"/scans/{scan_id}/findings", other_workspace).status_code == 404
    assert reviewer.get(f"/repositories/{other_repo}/scans", workspace).status_code == 404

    store(
        {
            **completed,
            "run_attempt": 3,
            "completed_at": "2026-12-21T02:34:30Z",
            "authority": "advisory",
            "advisory_reason": "workflow_unverified_dependencies",
        }
    )
    rows = {row["run_attempt"]: row for row in reviewer.get(pr_path, workspace).json()}
    assert rows[2]["superseded_at"] and rows[2]["is_current_trusted"]
    assert rows[3]["superseded_at"] is None and not rows[3]["is_current_trusted"]

    assert db.update("merge_requests", {"head_sha": "b" * 40}, id=pr["id"]).is_success
    assert all(
        row["superseded_at"] and not row["is_current_trusted"]
        for row in reviewer.get(pr_path, workspace).json()
    )
    store(
        {
            "provider_run_id": 78,
            "head_sha": "b" * 40,
            "status": "completed",
            "verdict": "block",
            "completed_at": "2026-12-21T02:35:00Z",
        }
    )
    store(
        {
            "provider_run_id": 79,
            "status": "completed",
            "verdict": "allow",
            "completed_at": "2026-12-21T02:36:00Z",
        }
    )
    current = [
        row for row in reviewer.get(pr_path, workspace).json() if row["superseded_at"] is None
    ]
    assert [row["provider_run_id"] for row in current] == [78]
