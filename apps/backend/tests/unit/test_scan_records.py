import io
import json
import zipfile

import pytest

from policydesk_api.services.scan_records import (
    ZIP_LIMIT,
    InvalidScanRecord,
    parse_annotations,
    parse_record,
)


def archive(contents, name="skillscan-audit.jsonl"):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
        zipped.writestr(name, contents)
    return stream.getvalue()


@pytest.mark.parametrize(
    ("verdict", "high", "reasons"),
    [
        ("allow", 0, []),
        ("block", 2, ["block-threshold", "uncalibrated-evidence"]),
        ("review", 1, ["review-threshold", "category-action:excessive-permission"]),
    ],
)
def test_ci_record(verdict, high, reasons):
    record = {
        "kind": "scan",
        "entry_point": "ci",
        "verdict": verdict,
        "reasons": reasons,
        "finding_counts": {"info": 0, "low": 0, "medium": 0, "high": high, "critical": 0},
        "category_counts": {"prompt-injection": high},
        "file_hashes": {"skills/sample/SKILL.md": "a" * 64},
        "content_hash": "b" * 64,
    }
    assert parse_record(archive(json.dumps(record) + "\n")) == record


@pytest.mark.parametrize(
    "data",
    [
        b"x" * (ZIP_LIMIT + 1),
        archive(b"x" * (5 * 1024 * 1024 + 1)),
        archive(b"{}\n{}", "../skillscan-audit.jsonl"),
        archive(b"{}\n{}"),
        archive(b"{broken"),
        archive(b'{"kind":"scan","kind":"scan"}'),
        archive(b'{"kind":"scan","verdict":"allow","unknown":true}'),
    ],
)
def test_invalid_record_is_rejected(data):
    with pytest.raises(InvalidScanRecord):
        parse_record(data)


def test_annotations_keep_plain_text_and_skip_non_findings():
    common = {"path": "skills/sample/SKILL.md", "start_line": 2, "end_line": 4}
    findings, errors = parse_annotations(
        [
            {
                **common,
                "title": "skillscan PI-011 (high)",
                "annotation_level": "failure",
                "message": "<strong>finding</strong> | evidence: " + "x" * 501,
            },
            {"title": "", "path": ".github", "message": "Process completed with exit code 2."},
            {
                "title": "skillscan",
                "message": "pending security review",
                "annotation_level": "failure",
            },
            {"title": "skillscan", "message": "job file is invalid", "annotation_level": "failure"},
        ]
    )
    assert findings == [
        {
            "path": common["path"],
            "line_start": 2,
            "line_end": 4,
            "rule_id": "PI-011",
            "severity": "high",
            "level": "failure",
            "message": "<strong>finding</strong>",
            "evidence": "x" * 500,
            "truncated": True,
        }
    ]
    assert errors == ["job file is invalid"]
