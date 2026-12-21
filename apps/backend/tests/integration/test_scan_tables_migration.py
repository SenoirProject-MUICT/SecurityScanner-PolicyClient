"""Exercise the scanner migration through PostgREST with real workspace roles."""

import uuid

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
