from datetime import UTC, datetime, timedelta

import pytest

from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401


@pytest.fixture
def queue(db, request):
    owner, reviewer, admin, outsider, workspace, _, repo, _ = request.getfixturevalue(
        "scanner_workspace"
    )
    connection = db.select("repositories", id=repo)[0]["connection_id"]
    assert db.update("repositories", {"is_linked": True}, id=repo).is_success
    # Marking safe needs a linked GitHub account that is not the pull request author's.
    for github_id, person in enumerate((owner, admin), start=9001):
        link = {
            "user_id": person.id,
            "github_user_id": github_id,
            "github_login": "octo",
            "access_token": "sealed",
        }
        assert db.insert("github_user_links", link).is_success

    def scan(
        run_id,
        *,
        pr=1,
        head=None,
        content="a",
        policy="1",
        verdict="review",
        advisory=False,
        **fields,
    ):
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
                    "head_sha": head or f"{pr:040x}",
                    "event_name": "pull_request",
                    "workflow_path": ".github/workflows/skillscan.yml",
                    "source": "webhook",
                    "authority": "advisory" if advisory else "trusted",
                    "advisory_reason": "fork" if advisory else None,
                    "status": "completed",
                    "verdict": verdict,
                    "content_hash": content * 64,
                    "policy_version": policy,
                    "severity_counts": {"medium": 1, "high": 2},
                    "category_counts": {"prompt-injection": 3, "scanner": 0},
                    "scanner_version": "1.4.0",
                    "rulepack_version": "1",
                    "completed_at": (
                        datetime(2026, 12, 21, tzinfo=UTC) + timedelta(minutes=run_id)
                    ).isoformat(),
                    **fields,
                },
            },
        )
        assert response.is_success, response.text
        if pr is not None:  # a test that already named an author keeps it
            db.insert(
                "scan_pull_authors", {"repository_id": repo, "pr_number": pr, "author_id": 9000}
            )
        return db.select("scan_runs", repository_id=repo, provider_run_id=run_id)[0]["id"]

    return owner, reviewer, admin, outsider, workspace, scan


def success(response):
    assert response.is_success, response.text
    return response.json()


def test_queue_lifecycle_assignment_and_completion_history(db, queue):
    owner, reviewer, admin, outsider, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"

    scan(1, advisory=True)
    assert success(owner.get(base)) == []
    first_scan = scan(2)
    scan(2)
    scan(30, advisory=True)
    (first,) = success(owner.get(base))
    assert first["scan_run_id"] == first_scan
    assert first["assignee_id"] in {owner.id, admin.id}
    assert first["suggested_severity"] == "high"

    scan(3, pr=2)
    second, first = success(owner.get(base))
    assert {first["assignee_id"], second["assignee_id"]} == {owner.id, admin.id}
    review = f"{base}/{first['id']}"
    assert reviewer.get(review).status_code == 403
    assert outsider.get(review).status_code == 403
    assert reviewer.rest.select("scan_reviews", id=first["id"]) == []
    assert outsider.rest.select("scan_reviews", id=first["id"]) == []
    assert (
        owner.rest.update("scan_reviews", {"assignee_id": owner.id}, id=first["id"]).status_code
        == 403
    )
    assert admin.put(f"{review}/assignee", json={"user_id": reviewer.id}).status_code == 422

    rpc_args = {"p_workspace_id": workspace, "p_review_id": first["id"], "p_assignee_id": None}
    assert reviewer.rest.rpc("assign_scan_review", rpc_args).status_code == 403
    assert outsider.rest.rpc("assign_scan_review", rpc_args).status_code == 403

    next_reviewer = admin if first["assignee_id"] == owner.id else owner
    assigned = success(next_reviewer.post(f"{review}/take"))
    assert assigned["assignee_id"] == next_reviewer.id
    success(next_reviewer.post(f"{review}/take"))
    assert (
        len(
            db.select(
                "notifications", workspace_id=workspace, type="workspace.scan_review_assigned"
            )
        )
        == 3
    )

    decision = {
        "decision": "risky",
        "risk_type_keys": ["other"],
        "severity": "low",
        "reason": "Reviewed the evidence",
        "revision": 0,
        "scan_run_id": first_scan,
    }
    completed = success(admin.put(f"{review}/decision", json=decision))
    assert completed["revision"] == 1
    assert completed["id"] == first["id"]

    carry_scan = scan(4, head="c" * 40)
    carried = success(owner.get(review))
    assert carried["scan_run_id"] == carry_scan
    assert carried["decision_scan_run_id"] == first_scan
    assert carried["decision"] == "risky"
    assert len(success(owner.get(base))) == 2

    decision.update(reason="Added context after discussion", revision=1, scan_run_id=carry_scan)
    edited = success(owner.put(f"{review}/decision", json=decision))
    assert edited["id"] == completed["id"]
    assert edited["revision"] == 2
    assert owner.put(f"{review}/decision", json=decision).status_code == 409
    history = success(owner.get(f"{review}/events"))
    labels = [entry for entry in history if entry["kind"] in {"completed", "edited"}]
    assert [entry["details"]["reason"] for entry in labels] == [
        "Reviewed the evidence",
        "Added context after discussion",
    ]
    assert all(entry["scan_run_id"] == first_scan for entry in labels)

    changed_scan = scan(5, policy="2")
    changed = next(row for row in success(owner.get(base)) if row["scan_run_id"] == changed_scan)
    assert changed["id"] != first["id"]
    assert changed["decision"] is None
    assert success(owner.get(review))["superseded_at"] is not None
    new_content_scan = scan(6, content="f", policy="2")
    new_content = success(owner.get(f"{base}?status=open&pr_number=1"))
    assert [row["scan_run_id"] for row in new_content] == [new_content_scan]
    assert success(owner.get(f"{base}/{changed['id']}"))["superseded_at"] is not None

    scan(7, content="f", policy="2", verdict="allow")
    assert (
        admin.put(
            f"{base}/{changed['id']}/decision",
            json=decision | {"revision": 0, "scan_run_id": changed_scan},
        ).status_code
        == 409
    )
    assert success(owner.get(f"{base}?status=open&pr_number=1")) == []


def test_workspace_risk_catalogue_versions_and_preserves_removed_keys(db, queue):
    owner, reviewer, admin, outsider, workspace, scan = queue
    base = f"/workspaces/{workspace}"
    catalogue = f"{base}/scan-risk-types"
    initial = success(owner.get(catalogue))
    assert initial["version"] == 1
    assert len(initial["types"]) == 17
    custom = {"key": "local-policy", "name": "Local policy", "definition": "A local risk"}
    assert admin.post(catalogue, json=custom).status_code == 403

    assert (
        admin.rest.rpc(
            "change_scan_risk_type",
            {
                "p_workspace_id": workspace,
                "p_key": custom["key"],
                "p_name": custom["name"],
                "p_definition": custom["definition"],
            },
        ).status_code
        == 403
    )
    assert reviewer.get(catalogue).status_code == 403
    assert outsider.get(catalogue).status_code == 403
    assert outsider.rest.select("scan_risk_types", order="key", workspace_id=workspace) == []
    assert success(owner.post(catalogue, json=custom))["version"] == 2
    assert owner.post(catalogue, json=custom).status_code == 409

    scan(1)
    (item,) = success(admin.get(f"{base}/scan-reviews"))
    decision_url = f"{base}/scan-reviews/{item['id']}/decision"
    labels = {
        "decision": "risky",
        "risk_type_keys": [custom["key"]],
        "severity": "high",
        "reason": "Local policy applies",
        "revision": 0,
        "scan_run_id": item["scan_run_id"],
    }
    assert success(admin.put(decision_url, json=labels))["risk_type_version"] == 2
    changed = success(owner.delete(f"{catalogue}/{custom['key']}"))
    assert changed["version"] == 3
    assert next(row for row in changed["types"] if row["key"] == custom["key"])["removed_at"]
    assert len(success(admin.get(f"{catalogue}?version=2"))["types"]) == 18
    assert len(success(admin.get(f"{catalogue}?version=3"))["types"]) == 17

    labels.update(reason="Clarified the finding", revision=1)
    assert success(admin.put(decision_url, json=labels))["risk_type_version"] == 3
    scan(2, pr=2)
    other = success(admin.get(f"{base}/scan-reviews"))[0]
    labels.update(revision=0, scan_run_id=other["scan_run_id"])
    assert admin.put(f"{base}/scan-reviews/{other['id']}/decision", json=labels).status_code == 422
    assert db.select("scan_review_events", review_id=item["id"])


def test_reassignment_audits_even_with_notifications_muted(db, queue):
    owner, _, admin, _, workspace, scan = queue
    base = f"/workspaces/{workspace}/scan-reviews"
    scan(1)
    (item,) = success(owner.get(f"{base}?status=open"))
    target = owner if item["assignee_id"] == admin.id else admin
    response = db.insert(
        "user_notification_preferences",
        {
            "user_id": target.id,
            "workspace_enabled": False,
        },
    )
    assert response.is_success, response.text

    review_url = f"{base}/{item['id']}"
    assert (
        success(admin.put(f"{review_url}/assignee", json={"user_id": target.id}))["assignee_id"]
        == target.id
    )
    assert (
        db.select(
            "notifications",
            user_id=target.id,
            workspace_id=workspace,
            type="workspace.scan_review_assigned",
        )
        == []
    )
    events = success(owner.get(f"{review_url}/events"))
    assert events[-1]["kind"] == "reassigned"
    assert events[-1]["actor_id"] == admin.id
    assert events[-1]["details"] == {
        "previous_assignee_id": item["assignee_id"],
        "assignee_id": target.id,
    }
