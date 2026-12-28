"""Training capture against a throwaway Supabase: snapshots, file verification, retention, exclusion."""

import hashlib
import logging
from datetime import UTC, datetime, timedelta

import pytest

from policydesk_api.integrations.github import GitHubError, GitHubRateLimited
from policydesk_api.services import training_capture
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401

SKILL = b"name: review\nUse the tool.\n"
NOTES = b"Remember the secret handshake.\n"
SECRET_LINE = "Remember the secret handshake."
FILES = {"skills/review.md": SKILL, "notes.md": NOTES}


def sha(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def success(response):
    assert response.is_success, response.text
    return response.json()


class FakeContents:
    """Serves file bytes by path and records what was asked for."""

    def __init__(self, files: dict[str, bytes | None], error: Exception | None = None):
        self.files, self.error, self.calls = files, error, []

    def read(self, path: str, ref: str):
        self.calls.append((path, ref))
        if self.error:
            raise self.error
        return self.files.get(path)


@pytest.fixture
def capture(db, scanner_workspace):  # noqa: F811
    owner, reviewer, admin, outsider, workspace, other_workspace, repo, other_repo = (
        scanner_workspace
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

    def scan(run_id, *, pr, files=None, severity="high", categories=None, head=None):
        files = FILES if files is None else files
        db.insert("scan_pull_authors", {"repository_id": repo, "pr_number": pr, "author_id": 9000})
        response = db.rpc(
            "store_scan_attempt",
            {
                "p_connection_id": connection,
                "p_files": [{"path": path, "sha256": sha(data)} for path, data in files.items()],
                "p_findings": [
                    {
                        "path": "skills/review.md",
                        "line_start": 2,
                        "line_end": 2,
                        "rule_id": "DE-001",
                        "severity": severity,
                        "message": "Sends data out",
                        "evidence": "Use the tool.",
                        "truncated": False,
                    }
                ],
                "p_run": {
                    "workspace_id": workspace,
                    "repository_id": repo,
                    "provider_run_id": run_id,
                    "run_attempt": 1,
                    "pr_number": pr,
                    "pr_url": f"https://github.com/scanner-test/repo/pull/{pr}",
                    "head_sha": head or f"{run_id:040x}",
                    "event_name": "pull_request",
                    "workflow_path": ".github/workflows/skillscan.yml",
                    "source": "webhook",
                    "authority": "trusted",
                    "status": "completed",
                    "verdict": "review",
                    "reasons": ["review-threshold"],
                    "content_hash": f"{run_id:064x}",
                    "scanner_version": "1.2.0",
                    "rulepack_version": "2026.12",
                    "policy_version": "1",
                    "severity_counts": {severity: 1},
                    "category_counts": categories or {"data-exfiltration": 1},
                    "completed_at": (
                        datetime(2026, 12, 21, tzinfo=UTC) + timedelta(minutes=run_id)
                    ).isoformat(),
                },
            },
        )
        assert response.is_success, response.text
        return db.select("scan_runs", repository_id=repo, provider_run_id=run_id)[0]

    def review_of(run):
        (review,) = db.select("scan_reviews", scan_run_id=run["id"])
        return review

    def decide(person, review, **labels):
        body = {
            "decision": "risky",
            "risk_type_keys": ["data-exfiltration"],
            "severity": "high",
            "reason": "Sends the notes to an outside host",
            "revision": review["revision"],
            "scan_run_id": review["scan_run_id"],
            **labels,
        }
        return success(
            person.put(f"/workspaces/{workspace}/scan-reviews/{review['id']}/decision", json=body)
        )

    def sample_of(review_id):
        (sample,) = db.select("training_samples", review_id=review_id)
        return sample

    def process(files=FILES, error=None):
        fake = FakeContents(files, error)
        training_capture.process_jobs(workspace_id=workspace, contents_for=lambda c, r: fake)
        return fake

    return {
        "owner": owner,
        "reviewer": reviewer,
        "admin": admin,
        "outsider": outsider,
        "workspace": workspace,
        "other_workspace": other_workspace,
        "repo": repo,
        "scan": scan,
        "review_of": review_of,
        "decide": decide,
        "sample_of": sample_of,
        "process": process,
    }


def files_of(db, sample_id):
    rows = db.select("training_sample_files", order="path", sample_id=sample_id)
    return {row["path"]: row for row in rows}


def test_completing_a_review_snapshots_a_sample_with_files_waiting_for_capture(db, capture):
    run = capture["scan"](1, pr=1)
    review = capture["review_of"](run)
    capture["decide"](capture["admin"], review)

    sample = capture["sample_of"](review["id"])
    assert sample["workspace_id"] == capture["workspace"]
    assert (sample["decision"], sample["severity"], sample["revision"]) == ("risky", "high", 1)
    assert sample["risk_type_keys"] == ["data-exfiltration"]
    assert sample["reviewer_id"] == capture["admin"].id
    assert sample["repository_full_name"] == "scanner-test/repo"
    assert sample["pr_number"] == 1
    assert sample["head_sha"] == run["head_sha"]
    assert sample["scan_run_id"] == run["id"]
    assert sample["disagreement"] == []
    assert sample["complete"] is False
    assert sample["excluded"] is False
    output = sample["scanner_output"]
    assert (output["verdict"], output["reasons"]) == ("review", ["review-threshold"])
    assert (output["scanner_version"], output["rulepack_version"]) == ("1.2.0", "2026.12")
    assert [(f["path"], f["line_start"], f["rule_id"]) for f in output["findings"]] == [
        ("skills/review.md", 2, "DE-001")
    ]

    files = files_of(db, sample["id"])
    assert {path: row["sha256"] for path, row in files.items()} == {
        path: sha(data) for path, data in FILES.items()
    }
    assert {row["status"] for row in files.values()} == {"pending"}
    assert all(row["text"] is None for row in files.values())
    assert len(db.select("training_capture_jobs", order="sample_id", sample_id=sample["id"])) == 1


def test_capture_reads_each_file_at_the_scanned_commit_and_stores_verified_text(db, capture):
    run = capture["scan"](2, pr=2)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample_id = capture["sample_of"](review["id"])["id"]

    fake = capture["process"]()

    assert sorted(fake.calls) == sorted((path, run["head_sha"]) for path in FILES)
    sample = capture["sample_of"](review["id"])
    assert sample["complete"] is True
    assert sample["incomplete_reason"] is None
    files = files_of(db, sample_id)
    assert files["skills/review.md"]["text"] == SKILL.decode()
    assert {row["status"] for row in files.values()} == {"stored"}
    assert db.select("training_capture_jobs", order="sample_id", sample_id=sample_id) == []

    # A second run has nothing to do and fetches nothing.
    assert capture["process"]().calls == []


def test_a_changed_file_is_marked_incomplete_and_its_text_is_never_stored(db, capture):
    run = capture["scan"](3, pr=3)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)

    capture["process"]({"skills/review.md": b"edited after the scan", "notes.md": NOTES})

    sample = capture["sample_of"](review["id"])
    files = files_of(db, sample["id"])
    assert files["skills/review.md"]["status"] == "mismatch"
    assert files["skills/review.md"]["text"] is None
    # A file that did verify is not kept either: an incomplete sample holds no text at all.
    assert (files["notes.md"]["status"], files["notes.md"]["text"]) == ("withheld", None)
    assert sample["complete"] is False
    assert sample["incomplete_reason"] == "mismatch"
    assert db.select("training_capture_jobs", order="sample_id", sample_id=sample["id"]) == []


def test_a_missing_file_is_marked_incomplete(db, capture):
    run = capture["scan"](4, pr=4)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)

    capture["process"]({"skills/review.md": SKILL})

    sample = capture["sample_of"](review["id"])
    files = files_of(db, sample["id"])
    assert files["notes.md"]["status"] == "missing"
    assert (files["skills/review.md"]["status"], files["skills/review.md"]["text"]) == (
        "withheld",
        None,
    )
    assert (sample["complete"], sample["incomplete_reason"]) == (False, "missing")


def test_the_database_refuses_text_that_does_not_match_the_scanned_hash(db, capture):
    run = capture["scan"](5, pr=5)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample = capture["sample_of"](review["id"])
    (job,) = db.select("training_capture_jobs", order="sample_id", sample_id=sample["id"])
    claimed = success(
        db.rpc(
            "claim_training_capture_jobs",
            {"p_limit": 5, "p_lease_seconds": 60, "p_workspace_id": capture["workspace"]},
        )
    )
    token = next(row["lease_token"] for row in claimed if row["sample_id"] == sample["id"])

    response = db.rpc(
        "store_training_sample_file",
        {
            "p_sample_id": sample["id"],
            "p_lease_token": token,
            "p_path": "notes.md",
            "p_status": "stored",
            "p_text": "someone else's text",
            "p_detail": None,
        },
    )
    assert response.is_success, response.text
    row = files_of(db, sample["id"])["notes.md"]
    assert (row["status"], row["text"]) == ("mismatch", None)
    assert job["sample_id"] == sample["id"]


def test_a_rate_limit_keeps_the_job_for_later_and_a_lease_blocks_other_workers(db, capture):
    run = capture["scan"](6, pr=6)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample_id = capture["sample_of"](review["id"])["id"]

    capture["process"](error=GitHubRateLimited("slow down", retry_after=120))

    (job,) = db.select("training_capture_jobs", order="sample_id", sample_id=sample_id)
    assert job["attempts"] == 1
    assert job["lease_until"] is None
    assert datetime.fromisoformat(job["next_attempt_at"]) > datetime.now(UTC) + timedelta(
        seconds=60
    )
    assert {r["status"] for r in files_of(db, sample_id).values()} == {"pending"}
    # Not due yet, so another run does not even ask GitHub.
    assert capture["process"]().calls == []

    assert db.update(
        "training_capture_jobs", {"next_attempt_at": "2020-01-01T00:00:00Z"}, sample_id=sample_id
    ).is_success
    first = success(
        db.rpc(
            "claim_training_capture_jobs",
            {"p_limit": 50, "p_lease_seconds": 600, "p_workspace_id": capture["workspace"]},
        )
    )
    second = success(
        db.rpc(
            "claim_training_capture_jobs",
            {"p_limit": 50, "p_lease_seconds": 600, "p_workspace_id": capture["workspace"]},
        )
    )
    assert [row["sample_id"] for row in first] == [sample_id]
    assert second == []


def test_a_job_that_keeps_failing_gives_up_and_marks_the_files_unavailable(db, capture):
    run = capture["scan"](7, pr=7)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample_id = capture["sample_of"](review["id"])["id"]

    for _ in range(training_capture.MAX_ATTEMPTS):
        db.update(
            "training_capture_jobs",
            {"next_attempt_at": "2020-01-01T00:00:00Z"},
            sample_id=sample_id,
        )
        capture["process"](error=GitHubError("GitHub could not be reached."))

    sample = capture["sample_of"](review["id"])
    assert db.select("training_capture_jobs", order="sample_id", sample_id=sample_id) == []
    assert {r["status"] for r in files_of(db, sample_id).values()} == {"unavailable"}
    assert (sample["complete"], sample["incomplete_reason"]) == (False, "unavailable")


def test_file_text_is_never_written_to_the_logs(db, capture, caplog):
    run = capture["scan"](8, pr=8)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)

    with caplog.at_level(logging.DEBUG):
        capture["process"]()
        capture["process"](error=RuntimeError(SECRET_LINE))

    assert SECRET_LINE not in caplog.text


def test_editing_a_finished_review_updates_the_same_sample_and_keeps_history(db, capture):
    run = capture["scan"](9, pr=9)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    capture["process"]()
    first = capture["sample_of"](review["id"])
    assert db.update(
        "training_samples",
        {
            "excluded": True,
            "excluded_by": capture["owner"].id,
            "excluded_at": "2026-12-21T00:00:00Z",
        },
        id=first["id"],
    ).is_success

    edited = capture["decide"](
        capture["admin"],
        db.select("scan_reviews", id=review["id"])[0],
        decision="safe",
        risk_type_keys=[],
        severity="info",
        reason="On reflection this is fine",
    )

    assert edited["revision"] == 2
    sample = capture["sample_of"](review["id"])
    assert sample["id"] == first["id"]
    assert (sample["decision"], sample["severity"], sample["revision"]) == ("safe", "info", 2)
    assert sample["reason"] == "On reflection this is fine"
    assert sample["reviewer_id"] == capture["admin"].id
    assert sample["disagreement"] == ["scanner-too-cautious", "severity-differs"]
    assert sample["excluded"] is True
    assert sample["complete"] is True
    assert files_of(db, sample["id"])["notes.md"]["text"] == NOTES.decode()
    history = db.select("training_sample_events", order="id", sample_id=sample["id"])
    changes = [e for e in history if e["kind"] in {"captured", "edited"}]
    assert [(e["kind"], e["revision"]) for e in changes] == [("captured", 1), ("edited", 2)]
    assert changes[0]["details"]["reason"] == "Sends the notes to an outside host"
    assert changes[1]["details"]["reason"] == "On reflection this is fine"
    assert changes[1]["actor_id"] == capture["admin"].id
    assert db.select("training_capture_jobs", order="sample_id", sample_id=sample["id"]) == []


def test_the_same_review_event_is_applied_once(db, capture):
    run = capture["scan"](10, pr=10)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample = capture["sample_of"](review["id"])
    (event,) = [
        e
        for e in db.select("scan_review_events", order="id", review_id=review["id"])
        if e["kind"] == "completed"
    ]

    for _ in range(2):
        assert db.rpc("capture_training_sample", {"p_event_id": event["id"]}).is_success

    assert len(db.select("training_samples", review_id=review["id"])) == 1
    assert [
        e["kind"] for e in db.select("training_sample_events", order="id", sample_id=sample["id"])
    ] == ["captured"]
    assert len(files_of(db, sample["id"])) == len(FILES)


@pytest.mark.parametrize(
    ("run_id", "labels", "severity", "categories", "expected"),
    [
        (
            101,
            {"risk_type_keys": ["data-exfiltration"], "severity": "high"},
            "high",
            {"data-exfiltration": 2},
            [],
        ),
        (
            102,
            {"risk_type_keys": ["prompt-injection"], "severity": "high"},
            "high",
            {"data-exfiltration": 2},
            ["scanner-missed"],
        ),
        (
            103,
            {"risk_type_keys": ["data-exfiltration"], "severity": "medium"},
            "high",
            {"data-exfiltration": 2},
            ["severity-differs"],
        ),
        (
            104,
            {"decision": "safe", "risk_type_keys": [], "severity": "high"},
            "high",
            {"data-exfiltration": 2},
            ["scanner-too-cautious"],
        ),
        (
            105,
            {"risk_type_keys": ["prompt-injection", "other"], "severity": "low"},
            "critical",
            {"prompt-injection": 1},
            ["scanner-missed", "severity-differs"],
        ),
    ],
    ids=["agree", "missed", "severity", "cautious", "missed-and-severity"],
)
def test_disagreement_between_scanner_and_reviewer_is_classified(
    db, capture, run_id, labels, severity, categories, expected
):
    run = capture["scan"](run_id, pr=run_id, severity=severity, categories=categories)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review, **labels)

    assert capture["sample_of"](review["id"])["disagreement"] == expected


def remove_repository(db, repository_id: str) -> None:
    """Delete a repository's records; only a disconnected repository's can be."""
    [row] = db.select("repositories", id=repository_id)
    assert db.delete("repository_connections", id=row["connection_id"]).is_success
    assert db.delete("repositories", id=repository_id).is_success


def test_samples_survive_the_repository_being_removed(db, capture):
    run = capture["scan"](11, pr=11)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    capture["process"]()
    sample = capture["sample_of"](review["id"])

    remove_repository(db, capture["repo"])

    assert db.select("scan_reviews", id=review["id"]) == []
    kept = capture["sample_of"](review["id"])
    assert kept["id"] == sample["id"]
    assert (kept["decision"], kept["repository_full_name"]) == ("risky", "scanner-test/repo")
    assert kept["scanner_output"]["verdict"] == "review"
    assert files_of(db, sample["id"])["notes.md"]["text"] == NOTES.decode()
    assert len(db.select("training_sample_events", sample_id=sample["id"])) >= 1


def test_a_pending_capture_for_a_removed_repository_is_marked_unavailable(db, capture):
    run = capture["scan"](12, pr=12)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample_id = capture["sample_of"](review["id"])["id"]
    remove_repository(db, capture["repo"])

    fake = capture["process"]()

    assert fake.calls == []
    sample = db.select("training_samples", id=sample_id)[0]
    assert {r["status"] for r in files_of(db, sample_id).values()} == {"unavailable"}
    assert (sample["complete"], sample["incomplete_reason"]) == (False, "unavailable")
    assert db.select("training_capture_jobs", order="sample_id", sample_id=sample_id) == []


def test_samples_are_readable_only_by_admins_and_owners_and_written_only_by_the_backend(
    db, anon, capture
):
    run = capture["scan"](13, pr=13)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    capture["process"]()
    sample = capture["sample_of"](review["id"])
    tables = {
        "training_samples": ({"id": sample["id"]}, {"reason": "changed"}),
        "training_sample_files": ({"sample_id": sample["id"]}, {"path": "changed"}),
        "training_sample_events": ({"sample_id": sample["id"]}, {"kind": "edited"}),
    }

    for table, (where, change) in tables.items():
        for allowed in (capture["owner"], capture["admin"]):
            assert allowed.rest.select(table, **where), table
        for denied in (capture["reviewer"], capture["outsider"]):
            assert denied.rest.select(table, **where) == [], table
        assert not anon.http.get(table).is_success
        for person in (capture["owner"], capture["admin"], capture["reviewer"]):
            assert person.rest.insert(table, {}).json()["code"] == "42501"
            assert person.rest.update(table, change, **where).json()["code"] == "42501"
            assert person.rest.delete(table, **where).json()["code"] == "42501"
    for table in ("training_capture_jobs", "training_settings", "training_retention_changes"):
        for person in (capture["owner"], capture["admin"]):
            assert person.rest.insert(table, {}).json()["code"] == "42501"
    assert capture["owner"].rest.http.get("training_capture_jobs").status_code == 403
    for function, args in (
        ("capture_training_sample", {"p_event_id": 1}),
        ("claim_training_capture_jobs", {"p_limit": 1, "p_lease_seconds": 1}),
        ("purge_expired_training_text", {"p_limit": 1}),
    ):
        assert capture["owner"].rest.rpc(function, args).status_code in (401, 403, 404)


def test_other_workspaces_cannot_read_a_sample(db, capture):
    run = capture["scan"](14, pr=14)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample = capture["sample_of"](review["id"])

    assert capture["outsider"].rest.select("training_samples", id=sample["id"]) == []
    assert capture["outsider"].rest.select("training_sample_files", sample_id=sample["id"]) == []


def test_admins_and_owners_can_exclude_a_sample_and_it_stays_excluded_after_edits(db, capture):
    run = capture["scan"](15, pr=15)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample = capture["sample_of"](review["id"])
    base = f"/workspaces/{capture['workspace']}/training-samples/{sample['id']}/exclusion"

    assert capture["reviewer"].put(base, json={"excluded": True}).status_code == 403
    assert capture["outsider"].put(base, json={"excluded": True}).status_code == 403
    assert capture["admin"].put(base, json={"excluded": "yes"}).status_code == 422

    excluded = success(capture["admin"].put(base, json={"excluded": True}))
    assert excluded["excluded"] is True
    assert excluded["excluded_by"] == capture["admin"].id
    stored = capture["sample_of"](review["id"])
    assert stored["excluded"] and stored["excluded_by"] == capture["admin"].id
    assert stored["excluded_at"]

    capture["decide"](
        capture["owner"], db.select("scan_reviews", id=review["id"])[0], reason="again"
    )
    assert capture["sample_of"](review["id"])["excluded"] is True

    included = success(capture["owner"].put(base, json={"excluded": False}))
    assert included["excluded"] is False and included["excluded_by"] is None
    kinds = [
        e["kind"] for e in db.select("training_sample_events", order="id", sample_id=sample["id"])
    ]
    assert kinds == ["captured", "excluded", "edited", "included"]


def test_a_sample_of_another_workspace_is_not_found_when_excluding(db, capture):
    run = capture["scan"](16, pr=16)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample = capture["sample_of"](review["id"])
    other = capture["outsider"]
    url = f"/workspaces/{capture['other_workspace']}/training-samples/{sample['id']}/exclusion"

    assert other.put(url, json={"excluded": True}).status_code == 404
    assert capture["sample_of"](review["id"])["excluded"] is False


def test_only_the_owner_sets_retention_and_every_change_is_audited(db, capture):
    url = f"/workspaces/{capture['workspace']}/training-settings"

    assert success(capture["admin"].get(url))["retention_days"] is None
    assert capture["reviewer"].get(url).status_code == 403
    assert capture["outsider"].get(url).status_code == 403
    assert capture["admin"].put(url, json={"retention_days": 30}).status_code == 403
    assert capture["owner"].put(url, json={"retention_days": 7}).status_code == 422

    saved = success(capture["owner"].put(url, json={"retention_days": 30}))
    assert saved["retention_days"] == 30
    assert saved["updated_by"] == capture["owner"].id
    assert success(capture["admin"].get(url))["retention_days"] == 30
    success(capture["owner"].put(url, json={"retention_days": 30}))
    success(capture["owner"].put(url, json={"retention_days": None}))

    changes = db.select("training_retention_changes", order="id", workspace_id=capture["workspace"])
    assert [(c["previous_days"], c["new_days"], c["actor_id"]) for c in changes] == [
        (None, 30, capture["owner"].id),
        (30, None, capture["owner"].id),
    ]
    assert len(capture["owner"].rest.select("training_retention_changes")) == 2


def test_the_purge_deletes_expired_text_but_keeps_labels_and_scanner_output(db, capture):
    old = capture["scan"](17, pr=17)
    recent = capture["scan"](18, pr=18)
    for run in (old, recent):
        capture["decide"](capture["owner"], capture["review_of"](run))
    capture["process"]()
    old_sample = capture["sample_of"](capture["review_of"](old)["id"])
    recent_sample = capture["sample_of"](capture["review_of"](recent)["id"])
    forty_days_ago = (datetime.now(UTC) - timedelta(days=40)).isoformat()
    assert db.update(
        "training_samples", {"created_at": forty_days_ago}, id=old_sample["id"]
    ).is_success

    # With the default (keep forever) nothing is purged.
    assert success(db.rpc("purge_expired_training_text", {"p_limit": 1000})) is not None
    assert files_of(db, old_sample["id"])["notes.md"]["text"] == NOTES.decode()

    success(
        capture["owner"].put(
            f"/workspaces/{capture['workspace']}/training-settings", json={"retention_days": 30}
        )
    )
    training_capture.purge_expired()

    purged = capture["sample_of"](capture["review_of"](old)["id"])
    files = files_of(db, old_sample["id"])
    assert {(row["status"], row["text"]) for row in files.values()} == {("purged", None)}
    assert all(row["sha256"] == sha(FILES[path]) for path, row in files.items())
    assert (purged["complete"], purged["incomplete_reason"]) == (False, "purged")
    assert purged["decision"] == "risky" and purged["reason"]
    assert purged["scanner_output"]["findings"][0]["rule_id"] == "DE-001"
    kinds = [
        e["kind"]
        for e in db.select("training_sample_events", order="id", sample_id=old_sample["id"])
    ]
    assert "text_purged" in kinds

    kept = files_of(db, recent_sample["id"])
    assert {row["status"] for row in kept.values()} == {"stored"}

    # An edit after the purge never brings the text back.
    capture["decide"](
        capture["owner"],
        db.select("scan_reviews", id=capture["review_of"](old)["id"])[0],
        reason="later",
    )
    assert {row["text"] for row in files_of(db, old_sample["id"]).values()} == {None}
    assert db.select("training_capture_jobs", order="sample_id", sample_id=old_sample["id"]) == []


def test_a_scan_with_more_files_than_the_limit_keeps_only_file_metadata(db, capture):
    many = {f"skills/file-{n:03d}.md": f"file {n}\n".encode() for n in range(201)}
    run = capture["scan"](20, pr=20, files=many)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample = capture["sample_of"](review["id"])

    assert db.select("training_capture_jobs", order="sample_id", sample_id=sample["id"]) == []
    fake = capture["process"](many)

    assert fake.calls == []
    files = files_of(db, sample["id"])
    assert len(files) == 201
    assert {row["status"] for row in files.values()} == {"skipped_limit"}
    assert all(row["text"] is None for row in files.values())
    assert (sample["complete"], sample["incomplete_reason"]) == (False, "skipped_limit")


def test_the_run_budget_stops_work_between_files_and_between_jobs(db, capture, monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(training_capture, "_clock", lambda: now[0])
    reviews = []
    for run_id in (21, 22):
        run = capture["scan"](run_id, pr=run_id)
        review = capture["review_of"](run)
        capture["decide"](capture["owner"], review)
        reviews.append(review)

    class SlowContents(FakeContents):
        def read(self, path, ref):
            now[0] += 100  # the first read uses up the whole budget
            return super().read(path, ref)

    fake = SlowContents(FILES)
    handled = training_capture.process_jobs(
        workspace_id=capture["workspace"], contents_for=lambda c, r: fake, run_seconds=50
    )

    assert handled == 0
    assert len(fake.calls) == 1
    stored = 0
    for review in reviews:
        sample = capture["sample_of"](review["id"])
        (job,) = db.select("training_capture_jobs", order="sample_id", sample_id=sample["id"])
        # A pause is not a failed attempt, and the job is due again at once.
        assert (job["attempts"], job["lease_until"]) == (0, None)
        assert datetime.fromisoformat(job["next_attempt_at"]) <= datetime.now(UTC)
        stored += sum(row["status"] == "stored" for row in files_of(db, sample["id"]).values())
    assert stored == 1

    now[0] = 5000.0
    assert capture["process"]().calls != []
    assert all(capture["sample_of"](review["id"])["complete"] for review in reviews)


def test_a_rate_limit_is_recorded_for_every_process_and_respected_by_capture(db, capture):
    run = capture["scan"](23, pr=23)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample_id = capture["sample_of"](review["id"])["id"]
    installation = db.select(
        "repository_connections",
        id=db.select("repositories", id=capture["repo"])[0]["connection_id"],
    )[0]["installation_id"]

    capture["process"](error=GitHubRateLimited("slow down", retry_after=300))
    remaining = success(db.rpc("github_cooldown_remaining", {"p_installation_id": installation}))
    assert 200 < remaining <= 300

    # A later run, even from another process, makes no GitHub call and does not use up an attempt.
    db.update(
        "training_capture_jobs", {"next_attempt_at": "2020-01-01T00:00:00Z"}, sample_id=sample_id
    )
    assert capture["process"]().calls == []
    (job,) = db.select("training_capture_jobs", order="sample_id", sample_id=sample_id)
    assert job["attempts"] == 1
    assert datetime.fromisoformat(job["next_attempt_at"]) > datetime.now(UTC) + timedelta(
        seconds=100
    )

    # A shorter cooldown never shortens a longer one.
    assert db.rpc(
        "start_github_cooldown", {"p_installation_id": installation, "p_seconds": 5}
    ).is_success
    assert success(db.rpc("github_cooldown_remaining", {"p_installation_id": installation})) > 200
    for function, args in (
        ("github_cooldown_remaining", {"p_installation_id": installation}),
        ("start_github_cooldown", {"p_installation_id": installation, "p_seconds": 1}),
    ):
        assert capture["owner"].rest.rpc(function, args).status_code in (401, 403, 404)


def test_text_that_verified_is_kept_only_while_the_capture_is_still_running(db, capture):
    run = capture["scan"](24, pr=24)
    review = capture["review_of"](run)
    capture["decide"](capture["owner"], review)
    sample_id = capture["sample_of"](review["id"])["id"]

    # One file is read, then GitHub is unreachable: the other file is still pending.
    class HalfWay(FakeContents):
        def read(self, path, ref):
            if self.calls:
                raise GitHubError("GitHub could not be reached.")
            return super().read(path, ref)

    training_capture.process_jobs(
        workspace_id=capture["workspace"], contents_for=lambda c, r: HalfWay(FILES)
    )
    assert {r["status"] for r in files_of(db, sample_id).values()} == {"stored", "pending"}

    # The capture ends, and the last file is gone: nothing of the sample is kept.
    db.update(
        "training_capture_jobs", {"next_attempt_at": "2020-01-01T00:00:00Z"}, sample_id=sample_id
    )
    capture["process"]({"notes.md": NOTES})
    files = files_of(db, sample_id)
    assert {row["status"] for row in files.values()} == {"missing", "withheld"}
    assert all(row["text"] is None for row in files.values())


def test_overlapping_first_retention_changes_are_audited_in_order(db, capture):
    from concurrent.futures import ThreadPoolExecutor

    owner, workspace = capture["outsider"], capture["other_workspace"]
    values = [30, 90, 365, 30, 90, 365, 90, 30]

    def save(days):
        response = owner.rest.rpc(
            "set_training_retention", {"p_workspace_id": workspace, "p_retention_days": days}
        )
        assert response.is_success, response.text

    with ThreadPoolExecutor(len(values)) as pool:
        list(pool.map(save, values))

    changes = db.select("training_retention_changes", order="id", workspace_id=workspace)
    assert changes[0]["previous_days"] is None
    for before, after in zip(changes, changes[1:], strict=False):
        assert after["previous_days"] == before["new_days"]
    saved = db.select("training_settings", workspace_id=workspace, order="workspace_id")[0]
    assert saved["retention_days"] == changes[-1]["new_days"]
