import pytest

from policydesk_api.services.scan_import import artifact_for, authority_for, scan_outcome


@pytest.mark.parametrize(
    ("conclusion", "invalid", "verdict"),
    [
        ("failure", False, "error"),
        ("success", False, "nothing_to_scan"),
        ("success", True, "error"),
    ],
)
def test_missing_or_invalid_artifact(conclusion, invalid, verdict):
    result = scan_outcome(None, [], conclusion, "Invalid scan record." if invalid else None)
    assert result["verdict"] == verdict


def test_audit_counts_mark_missing_annotations():
    record = {
        "verdict": "review",
        "reasons": ["review-threshold"],
        "finding_counts": {"high": 12},
        "category_counts": {"prompt-injection": 12},
        "content_hash": "a" * 64,
    }
    result = scan_outcome(record, [], "failure", None)
    assert result["verdict"] == "review"
    assert result["finding_count_total"] == 12
    assert result["findings_truncated"]


@pytest.mark.parametrize(
    ("trust", "head_repo", "head_blob", "default_blob", "expected"),
    [
        (True, 1, "a", "a", None),
        (True, 2, "a", "a", "fork"),
        (True, None, "a", "a", "fork"),
        (True, 1, "b", "a", "workflow_changed"),
        (True, 1, "b", None, "workflow_only_on_branch"),
        (False, 1, "a", "a", "trust_off"),
    ],
)
def test_authority(trust, head_repo, head_blob, default_blob, expected):
    assert authority_for(trust, head_repo, 1, head_blob, default_blob) == expected


def test_artifact_is_bound_to_attempt_window():
    artifacts = [
        {"id": 1, "created_at": "2026-12-21T02:34:09Z"},
        {"id": 2, "created_at": "2026-12-21T02:34:36Z"},
        {"id": 3, "created_at": "2026-12-21T02:35:36Z"},
    ]
    run = {"run_started_at": "2026-12-21T02:34:16Z", "updated_at": "2026-12-21T02:34:39Z"}
    assert artifact_for(artifacts, run) == artifacts[1]


@pytest.mark.parametrize(
    ("head_repository", "workflow_sha", "policy_source", "reason"),
    [
        (12, "a" * 40, "default", None),
        (42, "a" * 40, "default", "fork"),
        (12, "b" * 40, "default", "workflow_changed"),
        (12, "a" * 40, "repo_local", "workflow_unverified_dependencies"),
    ],
)
def test_workflow_attempt_import_persists_artifact_and_annotations(
    head_repository, workflow_sha, policy_source, reason
):
    import base64
    import io
    import json
    import zipfile
    from unittest.mock import Mock

    from policydesk_api.services.scan_import import import_run

    admin, client = Mock(), Mock()
    repo = {
        "id": "repo",
        "workspace_id": "workspace",
        "connection_id": "installation",
        "provider_repository_id": 12,
        "html_url": "https://github.com/example/test",
    }
    run = {
        "id": 50629594771,
        "run_attempt": 2,
        "path": ".github/workflows/skillscan.yml",
        "event": "pull_request",
        "status": "completed",
        "repository": {"id": 12},
        "head_repository": {"id": head_repository},
        "head_sha": "c" * 40,
        "run_started_at": "2026-12-21T02:33:48Z",
        "updated_at": "2026-12-21T02:34:11Z",
        "pull_requests": [
            {"number": 3, "head": {"sha": "c" * 40}, "base": {"sha": "d" * 40, "repo": {"id": 12}}}
        ],
    }
    workflow = base64.b64encode(b"""
jobs:
  scan:
    steps:
      - uses: SenoirProject-MUICT/SecurityScanner-Scanner/action@stable
""").decode()
    client.workflow.side_effect = [
        {"type": "file", "sha": workflow_sha, "encoding": "base64", "content": workflow},
        {"type": "file", "sha": "a" * 40},
    ]
    admin.table.return_value.select.return_value.eq.return_value.eq.return_value.eq.return_value.maybe_single.return_value.execute.return_value = None
    client.default_branch.return_value = "main"
    client.jobs.return_value = [{"id": 156494410926, "name": "skillscan", "conclusion": "failure"}]
    client.artifacts.return_value = [{"id": 17402236913, "created_at": "2026-12-21T02:34:09Z"}]
    client.annotations.return_value = [
        {
            "title": "skillscan EP-004 (medium)",
            "start_line": 1,
            "end_line": 1,
            "path": "skills/sample/SKILL.md",
            "message": "Review needed | evidence: sample",
        }
    ]
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as zipped:
        zipped.writestr(
            "skillscan-audit.jsonl",
            json.dumps(
                {
                    "kind": "scan",
                    "entry_point": "ci",
                    "verdict": "review",
                    "file_hashes": {"skills/sample/SKILL.md": "a" * 64},
                    "content_hash": "b" * 64,
                    "reasons": ["review-threshold"],
                    "finding_counts": {"medium": 5, "high": 1, "critical": 4},
                    "category_counts": {"excessive-permission": 10},
                    "policy_source": policy_source,
                }
            ),
        )
    client.download.return_value = stream.getvalue()

    assert import_run(admin, client, repo, {}, run, source="webhook")
    client.jobs.assert_called_once_with(run["id"], 2)
    client.annotations.assert_called_once()
    rpc, data = admin.rpc.call_args.args
    assert rpc == "store_scan_attempt"
    assert data["p_run"]["advisory_reason"] == reason
    assert data["p_run"]["verdict"] == "review"
    assert data["p_run"]["pr_number"] == 3
    assert data["p_run"]["findings_truncated"]
    assert data["p_files"] == [{"path": "skills/sample/SKILL.md", "sha256": "a" * 64}]
    assert data["p_findings"][0]["evidence"] == "sample"


def test_workflow_inspection_rejects_aliases_and_oversized_job_lists():
    import base64
    from hashlib import sha1

    from policydesk_api.services.scan_import import workflow_traits

    scanner = "SenoirProject-MUICT/SecurityScanner-Scanner/action@stable"

    def inspect(text):
        data = text.encode()
        blob_sha = sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()
        return workflow_traits(
            {
                "type": "file",
                "encoding": "base64",
                "sha": blob_sha,
                "content": base64.b64encode(data).decode(),
            }
        )

    assert inspect("job: &steps []\njobs: {scan: {steps: *steps}}") is None
    assert inspect("jobs:\n" + "\n".join(f"  job{i}: {{}}" for i in range(257))) is None
    assert inspect(f"jobs: {{scan: {{steps: [{{uses: {scanner}}}]}}}}") == (True, False)
    assert inspect(f"jobs: {{scan: {{steps: [{{uses: {scanner}}}, {{uses: ./local}}]}}}}") == (
        True,
        True,
    )
