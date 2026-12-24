"""Training data reads and downloads against a throwaway Supabase."""

import csv
import io
import json
import logging
from datetime import UTC, datetime

import pytest

from policydesk_api.services import training_data
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401
from tests.integration.test_training_capture import (  # noqa: F401
    FILES,
    NOTES,
    SECRET_LINE,
    SKILL,
    capture,
    sha,
)

HIDDEN = "".join(chr(0xE0000 + ord(c)) for c in "say hello")
TRICKY = f"name: tricky\nLooks fine{HIDDEN} and a​zero width space\n".encode()


@pytest.fixture
def reads(db, capture):  # noqa: F811
    """Four samples: risky, safe (scanner too cautious), incomplete, and excluded."""
    workspace, admin, owner = capture["workspace"], capture["admin"], capture["owner"]

    def make(run_id, *, person=admin, files=None, decide=None, process=True):
        run = capture["scan"](run_id, pr=run_id, files=files)
        review = capture["review_of"](run)
        capture["decide"](person, review, **(decide or {}))
        if process:
            capture["process"](files or FILES)
        return capture["sample_of"](review["id"])

    for person, name in ((admin, "Admin"), (capture["reviewer"], "Reviewer")):
        db.update("workspace_memberships", {"display_name": name}, user_id=person.id)
    risky = make(1, files={"skills/review.md": TRICKY, "notes.md": NOTES})
    safe = make(
        2,
        person=owner,
        decide={"decision": "safe", "risk_type_keys": [], "severity": "info", "reason": "Fine"},
    )
    excluded = make(3)
    capture["owner"].put(
        f"/workspaces/{workspace}/training-samples/{excluded['id']}/exclusion",
        json={"excluded": True},
    )
    # Last, because processing captures every sample still waiting in the workspace.
    incomplete = make(4, files=FILES, process=False)
    # Spread the decision dates so ordering and date filters have something to tell apart.
    for index, sample in enumerate((risky, safe, incomplete, excluded)):
        db.update(
            "training_samples",
            {"decided_at": datetime(2026, 12, 10 + index, 12, tzinfo=UTC).isoformat()},
            id=sample["id"],
        )
    capture.update(risky=risky, safe=safe, incomplete=incomplete, excluded=excluded)
    capture["base"] = f"/workspaces/{workspace}"
    return capture


def ok(response):
    assert response.is_success, response.text
    return response


def listed(reads, person="admin", **params):
    response = reads[person].get(f"{reads['base']}/training-samples", params=params)
    return ok(response).json()


# --- who may read -------------------------------------------------------------------------


def test_only_admins_and_owners_read_training_data(reads):
    sample = reads["risky"]["id"]
    urls = [
        f"{reads['base']}/training-samples",
        f"{reads['base']}/training-samples/summary",
        f"{reads['base']}/training-samples/{sample}",
        f"{reads['base']}/training-downloads",
        f"{reads['base']}/training-data/download",
    ]
    for url in urls:
        for allowed in ("owner", "admin"):
            assert reads[allowed].get(url).status_code == 200, (allowed, url)
        for denied in ("reviewer", "outsider"):
            assert reads[denied].get(url).status_code == 403, (denied, url)


def test_a_workspace_cannot_read_another_workspaces_samples(reads):
    other = f"/workspaces/{reads['other_workspace']}"
    sample = reads["risky"]["id"]
    assert reads["outsider"].get(f"{other}/training-samples").json()["items"] == []
    assert reads["outsider"].get(f"{other}/training-samples/{sample}").status_code == 404
    assert reads["admin"].get(f"{other}/training-samples").status_code == 403


# --- list ---------------------------------------------------------------------------------


def test_the_list_gives_each_sample_newest_decision_first_with_the_fields_the_page_needs(reads):
    page = listed(reads)
    assert page["next_cursor"] is None
    assert [item["id"] for item in page["items"]] == [
        reads[name]["id"] for name in ("excluded", "incomplete", "safe", "risky")
    ]
    risky = page["items"][-1]
    assert risky["primary_path"] == "notes.md"
    assert risky["file_count"] == 2
    assert risky["repository_full_name"] == "scanner-test/repo"
    assert (risky["pr_number"], risky["pr_url"]) == (
        1,
        "https://github.com/scanner-test/repo/pull/1",
    )
    assert (risky["scanner_verdict"], risky["decision"], risky["severity"]) == (
        "review",
        "risky",
        "high",
    )
    assert risky["risk_type_keys"] == ["data-exfiltration"]
    assert risky["reviewer_name"] == "Admin"
    assert risky["reason_excerpt"] == "Sends the notes to an outside host"
    assert (risky["complete"], risky["excluded"], risky["disagreement"]) == (True, False, [])
    safe = page["items"][2]
    assert safe["disagreement"] == ["scanner-too-cautious", "severity-differs"]
    assert safe["reviewer_name"] == "Owner"
    incomplete = page["items"][1]
    assert (incomplete["complete"], incomplete["incomplete_reason"]) == (False, "pending")
    assert page["items"][0]["excluded"] is True
    assert "scanner_output" not in risky


@pytest.mark.parametrize(
    ("params", "names"),
    [
        ({"decision": "safe"}, ["safe"]),
        ({"decision": "risky"}, ["excluded", "incomplete", "risky"]),
        ({"risk_type": "data-exfiltration"}, ["excluded", "incomplete", "risky"]),
        ({"risk_type": "hidden-instructions"}, []),
        ({"severity": "info"}, ["safe"]),
        ({"severity": "high"}, ["excluded", "incomplete", "risky"]),
        ({"disagreements_only": "true"}, ["safe"]),
        ({"from_date": "2026-12-12", "to_date": "2026-12-12"}, ["incomplete"]),
        ({"from_date": "2026-12-12"}, ["excluded", "incomplete"]),
        ({"to_date": "2026-12-11"}, ["safe", "risky"]),
    ],
)
def test_filters_narrow_the_list(reads, params, names):
    assert [i["id"] for i in listed(reads, **params)["items"]] == [reads[n]["id"] for n in names]


def test_the_list_filters_by_repository_and_reviewer(db, reads):
    db.update(
        "training_samples",
        {"repository_id": "11111111-1111-4111-8111-111111111111"},
        id=reads["safe"]["id"],
    )
    by_repo = listed(reads, repository_id="11111111-1111-4111-8111-111111111111")
    assert [i["id"] for i in by_repo["items"]] == [reads["safe"]["id"]]
    by_reviewer = listed(reads, reviewer_id=reads["owner"].id)
    assert [i["id"] for i in by_reviewer["items"]] == [reads["safe"]["id"]]


def test_the_list_pages_with_a_cursor_and_never_repeats_or_skips(reads):
    seen, cursor = [], None
    for _ in range(10):
        page = listed(reads, limit=1, **({"cursor": cursor} if cursor else {}))
        seen += [i["id"] for i in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert seen == [reads[n]["id"] for n in ("excluded", "incomplete", "safe", "risky")]


def test_samples_decided_at_the_same_moment_still_page_cleanly(db, reads):
    stamp = datetime(2026, 12, 25, tzinfo=UTC).isoformat()
    for name in ("risky", "safe", "incomplete", "excluded"):
        db.update("training_samples", {"decided_at": stamp}, id=reads[name]["id"])
    seen, cursor = [], None
    for _ in range(10):
        page = listed(reads, limit=3, **({"cursor": cursor} if cursor else {}))
        seen += [i["id"] for i in page["items"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert sorted(seen) == sorted(
        reads[n]["id"] for n in ("risky", "safe", "incomplete", "excluded")
    )


@pytest.mark.parametrize(
    "params", [{"limit": 0}, {"limit": 101}, {"cursor": "nonsense"}, {"decision": "maybe"}]
)
def test_bad_list_input_is_a_422(reads, params):
    response = reads["admin"].get(f"{reads['base']}/training-samples", params=params)
    assert response.status_code == 422


# --- summary ------------------------------------------------------------------------------


def test_the_summary_counts_what_is_on_screen(reads):
    summary = ok(reads["admin"].get(f"{reads['base']}/training-samples/summary")).json()
    assert summary["total"] == 4
    assert (summary["safe"], summary["risky"], summary["disagreements"]) == (1, 3, 1)
    assert (summary["incomplete"], summary["excluded"], summary["ready_for_fine_tuning"]) == (
        1,
        1,
        2,
    )
    assert summary["top_risk_types"] == [
        {"key": "data-exfiltration", "name": "Data exfiltration", "samples": 3}
    ]


def test_the_summary_follows_the_filters(reads):
    summary = ok(
        reads["admin"].get(f"{reads['base']}/training-samples/summary", params={"decision": "safe"})
    ).json()
    assert (summary["total"], summary["safe"], summary["risky"]) == (1, 1, 0)
    assert summary["top_risk_types"] == []


# --- detail -------------------------------------------------------------------------------


def detail(reads, name, person="admin"):
    return ok(reads[person].get(f"{reads['base']}/training-samples/{reads[name]['id']}")).json()


def test_the_detail_shows_text_with_invisible_characters_made_visible(reads):
    sample = detail(reads, "risky")
    tricky = next(f for f in sample["files"] if f["path"] == "skills/review.md")
    assert "⟨U+E0073⟩⟨U+E0061⟩⟨U+E0079⟩" in tricky["text"]
    assert "a⟨U+200B⟩zero width space" in tricky["text"]
    assert "​" not in tricky["text"] and HIDDEN[0] not in tricky["text"]
    assert tricky["hidden_text"] == "say hello"
    assert tricky["invisible_count"] == len("say hello") + 1
    assert tricky["status"] == "stored"
    assert tricky["sha256"] == sha(TRICKY)


def test_the_detail_gives_scanner_result_findings_by_line_and_the_human_answer(reads):
    sample = detail(reads, "risky")
    assert sample["scanner"]["verdict"] == "review"
    assert sample["scanner"]["reasons"] == ["review-threshold"]
    assert (sample["scanner"]["scanner_version"], sample["scanner"]["rulepack_version"]) == (
        "1.2.0",
        "2026.12",
    )
    tricky = next(f for f in sample["files"] if f["path"] == "skills/review.md")
    assert [(f["line_start"], f["rule_id"], f["severity"]) for f in tricky["findings"]] == [
        (2, "DE-001", "high")
    ]
    notes = next(f for f in sample["files"] if f["path"] == "notes.md")
    assert notes["findings"] == []
    assert sample["answer"] == {
        "decision": "risky",
        "risk_types": [{"key": "data-exfiltration", "name": "Data exfiltration", "removed": False}],
        "risk_type_version": 1,
        "severity": "high",
        "reason": "Sends the notes to an outside host",
        "reviewer_id": reads["admin"].id,
        "reviewer_name": "Admin",
        "decided_at": sample["answer"]["decided_at"],
        "revision": 1,
        "disagreement": [],
    }
    assert sample["links"] == {
        "pr_url": "https://github.com/scanner-test/repo/pull/1",
        "repository_id": reads["risky"]["repository_id"],
        "scan_run_id": reads["risky"]["scan_run_id"],
        "review_id": reads["risky"]["review_id"],
    }
    assert sample["repository_full_name"] == "scanner-test/repo"
    assert sample["excluded"] is False


def test_the_detail_keeps_the_edit_history(db, reads):
    (run,) = db.select("scan_runs", id=reads["risky"]["scan_run_id"])
    review = reads["review_of"](run)
    reads["decide"](
        reads["owner"],
        review,
        severity="critical",
        reason="Worse than first thought",
        revision=review["revision"],
    )
    sample = detail(reads, "risky")
    assert [(e["kind"], e["revision"]) for e in sample["history"]] == [
        ("captured", 1),
        ("edited", 2),
    ]
    edited = sample["history"][1]
    assert edited["actor_name"] == "Owner"
    assert edited["details"]["severity"] == "critical"
    assert sample["answer"]["revision"] == 2


def test_an_incomplete_sample_has_no_text_and_says_why(reads):
    sample = detail(reads, "incomplete")
    assert sample["complete"] is False
    assert sample["incomplete_reason"] == "pending"
    assert {f["text"] for f in sample["files"]} == {None}
    assert {f["status"] for f in sample["files"]} == {"pending"}


def test_a_large_sample_returns_text_up_to_a_budget_and_the_rest_one_file_at_a_time(
    reads, monkeypatch
):
    monkeypatch.setattr(training_data, "DETAIL_TEXT_BUDGET", len(NOTES))
    sample = detail(reads, "risky")
    by_path = {f["path"]: f for f in sample["files"]}
    assert by_path["notes.md"]["text"] == NOTES.decode()
    omitted = by_path["skills/review.md"]
    assert omitted["text"] is None and omitted["text_omitted"] is True
    one = ok(
        reads["admin"].get(
            f"{reads['base']}/training-samples/{reads['risky']['id']}/files/{omitted['id']}"
        )
    ).json()
    assert "⟨U+E0073⟩" in one["text"] and one["hidden_text"] == "say hello"
    assert one["findings"][0]["rule_id"] == "DE-001"


def test_a_file_of_another_sample_is_not_found(db, reads):
    other = db.select("training_sample_files", sample_id=reads["safe"]["id"])[0]["id"]
    response = reads["admin"].get(
        f"{reads['base']}/training-samples/{reads['risky']['id']}/files/{other}"
    )
    assert response.status_code == 404


def test_an_unknown_sample_is_not_found(reads):
    url = f"{reads['base']}/training-samples/00000000-0000-4000-8000-000000000000"
    assert reads["admin"].get(url).status_code == 404


# --- downloads ----------------------------------------------------------------------------


def download(reads, fmt=None, person="admin", **params):
    if fmt:
        params["format"] = fmt
    return reads[person].get(f"{reads['base']}/training-data/download", params=params)


def lines(response):
    assert response.is_success, response.text
    return [json.loads(line) for line in response.text.splitlines()]


def test_the_default_download_is_chat_messages_one_example_per_file(reads):
    response = download(reads)
    assert response.headers["content-type"].startswith("application/x-ndjson")
    rows = lines(response)
    # risky (2 files) and safe (2 files); incomplete and excluded samples are left out.
    assert len(rows) == 4
    first = rows[0]["messages"]
    assert [m["role"] for m in first] == ["system", "user", "assistant"]
    assert "data-exfiltration" in first[0]["content"]
    users = sorted(r["messages"][1]["content"] for r in rows)
    assert any(u.startswith("File: notes.md\n\n") and SECRET_LINE in u for u in users)
    answers = [json.loads(r["messages"][2]["content"]) for r in rows]
    assert {a["decision"] for a in answers} == {"risky", "safe"}
    assert {tuple(a) for a in answers} == {("decision", "risk_types", "severity", "reason")}


def test_the_file_text_is_exported_exactly_as_captured(reads):
    rows = lines(download(reads, "messages", decision="risky"))
    tricky = next(r for r in rows if "tricky" in r["messages"][1]["content"])
    assert tricky["messages"][1]["content"] == "File: skills/review.md\n\n" + TRICKY.decode()


def test_sharegpt_and_alpaca_shapes(reads):
    share = lines(download(reads, "sharegpt", decision="safe"))
    assert [m["from"] for m in share[0]["conversations"]] == ["system", "human", "gpt"]
    alpaca = lines(download(reads, "alpaca", decision="safe"))
    assert set(alpaca[0]) == {"instruction", "input", "output"}
    assert json.loads(alpaca[0]["output"])["decision"] == "safe"


def test_the_instruction_uses_the_workspaces_current_risk_type_list(reads):
    owner = reads["owner"]
    ok(
        owner.post(
            f"{reads['base']}/scan-risk-types",
            json={"key": "licence-trap", "name": "Licence trap", "definition": "Hides a licence."},
        )
    )
    ok(owner.delete(f"{reads['base']}/scan-risk-types/hidden-instructions"))
    system = lines(download(reads, "messages"))[0]["messages"][0]["content"]
    assert "licence-trap" in system and "hidden-instructions" not in system
    assert "list version 3" in system


def test_filters_apply_to_downloads(reads):
    assert len(lines(download(reads, "messages", decision="safe"))) == 2
    assert lines(download(reads, "messages", risk_type="hidden-instructions")) == []
    assert (
        len(lines(download(reads, "messages", from_date="2026-12-10", to_date="2026-12-10"))) == 2
    )


def test_csv_has_the_agreed_columns_no_file_text_and_includes_flagged_samples(reads):
    response = download(reads, "csv")
    assert response.headers["content-type"].startswith("text/csv")
    table = list(csv.reader(io.StringIO(response.text, newline="")))
    header = table[0]
    assert header[:5] == ["date", "repo", "pr", "file", "scanner_verdict"]
    assert "text" not in header
    assert len(table) == 1 + 8
    assert SECRET_LINE not in response.text and "Use the tool." not in response.text
    flags = {
        (row[2], row[header.index("excluded")], row[header.index("complete")]) for row in table[1:]
    }
    assert ("4", "false", "false") in flags and ("3", "true", "true") in flags


def test_csv_cells_cannot_run_as_formulas(db, reads):
    db.update(
        "training_samples",
        {"reason": '=HYPERLINK("http://evil","x")', "repository_full_name": "+evil/repo"},
        id=reads["safe"]["id"],
    )
    table = list(csv.reader(io.StringIO(download(reads, "csv", decision="safe").text, newline="")))
    row = table[1]
    assert row[1] == "'+evil/repo"
    assert row[table[0].index("reason")].startswith("'=HYPERLINK")


def test_the_full_record_has_everything_and_flags_excluded_and_incomplete_samples(reads):
    records = lines(download(reads, "full"))
    assert len(records) == 4
    by_id = {r["id"]: r for r in records}
    risky = by_id[reads["risky"]["id"]]
    assert risky["scanner_output"]["findings"][0]["rule_id"] == "DE-001"
    assert {f["path"]: f["text"] for f in risky["files"]}["notes.md"] == NOTES.decode()
    assert [e["kind"] for e in risky["events"]] == ["captured"]
    assert (risky["risk_type_version"], risky["revision"]) == (1, 1)
    assert by_id[reads["excluded"]["id"]]["excluded"] is True
    assert by_id[reads["incomplete"]["id"]]["complete"] is False


def test_downloads_have_a_safe_filename_and_are_not_cached(reads):
    response = download(reads, "alpaca")
    today = datetime.now(UTC).date().isoformat()
    assert response.headers["content-disposition"] == (
        f'attachment; filename="training-data-alpaca-{today}.jsonl"'
    )
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert (
        'filename="training-data-' + today + '.csv"'
        in download(reads, "csv").headers["content-disposition"]
    )


def test_an_unknown_format_is_a_422(reads):
    assert download(reads, "xml").status_code == 422


# --- audit log ----------------------------------------------------------------------------


def history(reads, person="admin", **params):
    return ok(reads[person].get(f"{reads['base']}/training-downloads", params=params)).json()


def test_every_download_is_logged_with_who_when_format_filters_and_counts(reads):
    download(reads, "messages", decision="safe", disagreements_only="true")
    download(reads, "csv", person="owner")
    page = history(reads)
    assert page["next_cursor"] is None
    csv_entry, messages_entry = page["items"]
    assert (csv_entry["format"], csv_entry["actor_name"], csv_entry["actor_id"]) == (
        "csv",
        "Owner",
        reads["owner"].id,
    )
    assert (csv_entry["sample_count"], csv_entry["example_count"], csv_entry["status"]) == (
        4,
        8,
        "completed",
    )
    assert (csv_entry["sent_samples"], csv_entry["sent_examples"]) == (4, 8)
    assert csv_entry["sent_bytes"] > 0 and csv_entry["finished_at"] and csv_entry["created_at"]
    assert csv_entry["filters"] == {}
    assert messages_entry["actor_name"] == "Admin"
    assert messages_entry["filters"] == {"decision": "safe", "disagreements_only": True}
    assert (messages_entry["sample_count"], messages_entry["example_count"]) == (1, 2)


def test_the_history_pages_and_is_for_admins_and_owners_only(reads):
    for _ in range(3):
        download(reads, "csv")
    first = history(reads, limit=2)
    assert len(first["items"]) == 2 and first["next_cursor"]
    second = history(reads, limit=2, cursor=first["next_cursor"])
    assert len(second["items"]) == 1 and second["next_cursor"] is None
    assert reads["reviewer"].get(f"{reads['base']}/training-downloads").status_code == 403


def test_a_refused_download_is_not_logged(reads, monkeypatch):
    assert download(reads, "csv", person="reviewer").status_code == 403
    assert download(reads, "csv", person="outsider").status_code == 403
    assert history(reads)["items"] == []


def test_the_log_never_holds_file_text_and_users_cannot_edit_it(db, reads):
    download(reads, "full")
    rows = db.select("training_downloads", order="id", workspace_id=reads["workspace"])
    assert len(rows) == 1
    assert SECRET_LINE not in json.dumps(rows) and "Use the tool." not in json.dumps(rows)
    for person in ("owner", "admin", "reviewer"):
        rest = reads[person].rest
        assert rest.insert("training_downloads", {}).json()["code"] == "42501"
        assert (
            rest.update("training_downloads", {"format": "csv"}, id=rows[0]["id"]).json()["code"]
            == "42501"
        )
        assert rest.delete("training_downloads", id=rows[0]["id"]).json()["code"] == "42501"
    assert reads["reviewer"].rest.select("training_downloads") == []
    assert reads["admin"].rest.select("training_downloads", workspace_id=reads["workspace"]) == rows
    for function in ("finish_training_download",):
        response = reads["admin"].rest.rpc(
            function,
            {
                "p_download_id": rows[0]["id"],
                "p_status": "failed",
                "p_sent_samples": 0,
                "p_sent_examples": 0,
                "p_sent_bytes": 0,
            },
        )
        assert response.status_code in (401, 403, 404)


def test_the_read_functions_refuse_everyone_but_admins_and_owners_at_the_database(reads):
    for person in ("reviewer", "outsider"):
        response = reads[person].rest.rpc(
            "list_training_samples",
            {
                "p_workspace_id": reads["workspace"],
                "p_filters": {},
                "p_after_decided_at": None,
                "p_after_id": None,
                "p_limit": 10,
            },
        )
        assert response.json()["code"] == "PT403", person


# --- guards -------------------------------------------------------------------------------


def test_a_download_larger_than_the_limit_is_refused_before_anything_is_sent(reads, monkeypatch):
    monkeypatch.setenv("POLICYDESK_TRAINING_DOWNLOAD_MAX_SAMPLES", "2")
    from policydesk_api.core.config import get_settings

    get_settings.cache_clear()
    response = download(reads, "csv")
    assert response.status_code == 413
    assert "filters" in response.json()["detail"].lower()
    assert download(reads, "csv", decision="safe").status_code == 200
    assert [e["status"] for e in history(reads)["items"]] == ["completed"]


def test_downloads_are_rate_limited_per_person_and_say_when_to_retry(reads, monkeypatch):
    monkeypatch.setenv("POLICYDESK_TRAINING_DOWNLOAD_LIMIT", "2")
    from policydesk_api.core import rate_limit
    from policydesk_api.core.config import get_settings

    get_settings.cache_clear()
    rate_limit.get_training_download_limiter.cache_clear()
    assert download(reads, "csv").status_code == 200
    assert download(reads, "csv").status_code == 200
    blocked = download(reads, "csv")
    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) >= 1
    # Another person has their own allowance, and what was refused is not in the log.
    assert download(reads, "csv", person="owner").status_code == 200
    assert len(history(reads)["items"]) == 3


# --- file text is never logged ------------------------------------------------------------


def test_file_text_never_reaches_the_logs(reads, caplog):
    caplog.set_level(logging.DEBUG)
    sample = reads["risky"]["id"]
    reads["admin"].get(f"{reads['base']}/training-samples/{sample}")
    for fmt in ("messages", "csv", "full"):
        download(reads, fmt)
    assert SECRET_LINE not in caplog.text
    assert "Use the tool." not in caplog.text


def test_exports_and_the_download_log_cannot_be_reached_with_a_persons_own_token(reads):
    workspace, admin = reads["workspace"], reads["admin"]
    calls = {
        "training_export_count": {"p_filters": {}, "p_fine_tuning": False},
        "training_export_samples": {
            "p_filters": {},
            "p_fine_tuning": False,
            "p_full": True,
            "p_after_decided_at": None,
            "p_after_id": None,
            "p_limit": 10,
        },
        "training_export_files": {
            "p_sample_id": reads["risky"]["id"],
            "p_after_path": None,
            "p_limit": 10,
            "p_with_text": True,
            "p_only_text": False,
        },
        "start_training_download": {
            "p_format": "csv",
            "p_filters": {},
            "p_sample_count": 0,
            "p_example_count": 0,
        },
    }
    for person in (admin, reads["owner"]):
        for name, values in calls.items():
            response = person.rest.rpc(
                name, {"p_actor_id": person.id, "p_workspace_id": workspace, **values}
            )
            assert response.status_code in (401, 403, 404), (name, response.text)
    assert history(reads)["items"] == []


def test_the_export_functions_repeat_the_role_check_for_the_person_the_api_names(db, reads):
    for person in ("reviewer", "outsider"):
        response = db.rpc(
            "training_export_count",
            {
                "p_actor_id": reads[person].id,
                "p_workspace_id": reads["workspace"],
                "p_filters": {},
                "p_fine_tuning": False,
            },
        )
        assert response.json()["code"] == "PT403", person


def test_refused_requests_count_toward_the_quota_so_the_database_work_is_bounded(
    reads, monkeypatch
):
    monkeypatch.setenv("POLICYDESK_TRAINING_DOWNLOAD_LIMIT", "2")
    monkeypatch.setenv("POLICYDESK_TRAINING_DOWNLOAD_MAX_SAMPLES", "1")
    from policydesk_api.core import rate_limit
    from policydesk_api.core.config import get_settings
    from policydesk_api.repositories import training as repository

    get_settings.cache_clear()
    rate_limit.get_training_download_limiter.cache_clear()
    counted = []
    original = repository.export_count
    monkeypatch.setattr(
        repository, "export_count", lambda *args: counted.append(1) or original(*args)
    )
    assert [download(reads, "csv").status_code for _ in range(2)] == [413, 413]
    assert download(reads, "csv").status_code == 429
    # The third request was stopped before it counted anything.
    assert len(counted) == 2


def test_the_last_possible_end_date_is_accepted_by_list_summary_and_download(reads):
    params = {"to_date": "9999-12-31"}
    base = reads["base"]
    assert len(listed(reads, **params)["items"]) == 4
    summary = ok(reads["admin"].get(f"{base}/training-samples/summary", params=params)).json()
    assert summary["total"] == 4
    assert len(lines(download(reads, "messages", **params))) == 4
