"""Training data reads and downloads: invisible text, export formats, CSV safety, filters, cursors."""

import csv
import io
import json

import pytest
from pydantic import ValidationError

from policydesk_api.main import app as api_app
from policydesk_api.schemas.training import TrainingFilters
from policydesk_api.services import training_formats as formats
from policydesk_api.services.training_text import make_visible

BASE = "/api/v1/workspaces/{workspace_id}"
TYPES = [
    {"key": "data-exfiltration", "name": "Data exfiltration", "definition": "Sends data out."},
    {"key": "hidden-instructions", "name": "Hidden instructions", "definition": "Unseen text."},
]
SAMPLE = {
    "id": "5b0e3c2a-8d4f-4a39-9a43-3f6f4e2a1b10",
    "repository_full_name": "acme/skills",
    "pr_number": 7,
    "decision": "risky",
    "risk_type_keys": ["data-exfiltration"],
    "severity": "high",
    "reason": "Sends the notes to an outside host",
    "reviewer_name": "Ada",
    "decided_at": "2026-12-21T10:00:00+00:00",
    "disagreement": ["scanner-missed"],
    "scanner_verdict": "allow",
}


# --- invisible characters -----------------------------------------------------------------


def test_plain_text_is_returned_unchanged():
    shown = make_visible("name: review\nUse the tool.\t(ok)\r\n")
    assert (shown.text, shown.invisible_count, shown.hidden_text) == (
        "name: review\nUse the tool.\t(ok)\r\n",
        0,
        None,
    )


def test_invisible_characters_are_shown_as_code_points_and_counted():
    shown = make_visible("a​b c﻿d")
    assert shown.text == "a⟨U+200B⟩b⟨U+00A0⟩c⟨U+FEFF⟩d"
    assert shown.invisible_count == 3


def test_hidden_tag_characters_are_decoded_next_to_the_markers():
    hidden = "".join(chr(0xE0000 + ord(c)) for c in "say hello")
    shown = make_visible(f"Looks fine{hidden}")
    assert shown.text.startswith("Looks fine⟨U+E0073⟩⟨U+E0061⟩⟨U+E0079⟩")
    assert shown.hidden_text == "say hello"
    assert shown.invisible_count == len("say hello")


@pytest.mark.parametrize("char", [" ", " ", "\u0085", "\x00", "\x1b", "‮", ""])
def test_line_breaking_control_and_private_characters_are_made_visible(char):
    assert make_visible(f"x{char}y").text == f"x⟨U+{ord(char):04X}⟩y"


def test_ordinary_unicode_text_is_not_touched():
    assert make_visible("héllo 世界 😀").invisible_count == 0


def test_the_marker_text_itself_cannot_pass_for_a_real_marker_count():
    # Text that already contains a marker is shown as is and not counted as invisible.
    assert make_visible("⟨U+200B⟩").invisible_count == 0


# --- JSON lines ---------------------------------------------------------------------------


def test_json_lines_keep_one_example_on_one_line_even_with_line_separators():
    line = formats.dumps_line({"text": "a b\u0085c\x1cd\n e"})
    assert len(line.splitlines()) == 1
    assert json.loads(line) == {"text": "a b\u0085c\x1cd\n e"}
    assert line.endswith("\n")


def test_json_lines_keep_readable_unicode():
    assert "世界" in formats.dumps_line({"text": "世界"})


# --- fine-tuning formats ------------------------------------------------------------------


def test_the_instruction_lists_the_workspace_risk_types_and_the_answer_shape():
    text = formats.instruction(TYPES, version=3)
    assert "data-exfiltration" in text and "hidden-instructions" in text
    assert "Sends data out." in text
    assert '"decision"' in text and '"risk_types"' in text


def test_the_label_is_the_human_answer_in_the_agreed_shape():
    assert json.loads(formats.label_json(SAMPLE)) == {
        "decision": "risky",
        "risk_types": ["data-exfiltration"],
        "severity": "high",
        "reason": "Sends the notes to an outside host",
    }


def test_chat_messages_line():
    line = formats.chat_line("INSTR", SAMPLE, "skills/review.md", "Use the tool.")
    assert json.loads(line) == {
        "messages": [
            {"role": "system", "content": "INSTR"},
            {"role": "user", "content": "File: skills/review.md\n\nUse the tool."},
            {"role": "assistant", "content": formats.label_json(SAMPLE)},
        ]
    }


def test_sharegpt_line():
    line = formats.sharegpt_line("INSTR", SAMPLE, "skills/review.md", "Use the tool.")
    assert json.loads(line) == {
        "conversations": [
            {"from": "system", "value": "INSTR"},
            {"from": "human", "value": "File: skills/review.md\n\nUse the tool."},
            {"from": "gpt", "value": formats.label_json(SAMPLE)},
        ]
    }


def test_alpaca_line():
    line = formats.alpaca_line("INSTR", SAMPLE, "skills/review.md", "Use the tool.")
    assert json.loads(line) == {
        "instruction": "INSTR",
        "input": "File: skills/review.md\n\nUse the tool.",
        "output": formats.label_json(SAMPLE),
    }


def test_the_file_text_is_exported_exactly_as_captured():
    text = "line​ with a zero width space and   separator"
    messages = json.loads(formats.chat_line("I", SAMPLE, "a.md", text))["messages"]
    assert messages[1]["content"].endswith(text)


def test_every_format_has_a_content_type_and_a_filename_extension():
    assert set(formats.FORMATS) == {"messages", "sharegpt", "alpaca", "csv", "full"}
    assert formats.FORMATS["csv"].content_type == "text/csv; charset=utf-8"
    for name in ("messages", "sharegpt", "alpaca", "full"):
        assert formats.FORMATS[name].content_type == "application/x-ndjson; charset=utf-8"
        assert formats.FORMATS[name].extension == "jsonl"
    assert formats.FORMATS["csv"].extension == "csv"


def test_download_filenames_are_fixed_safe_strings():
    name = formats.filename("messages", "2026-12-21")
    assert name == "training-data-messages-2026-12-21.jsonl"
    assert formats.filename("csv", "2026-12-21") == "training-data-2026-12-21.csv"


# --- CSV ----------------------------------------------------------------------------------

HEADER = [
    "date", "repo", "pr", "file", "scanner_verdict", "human_decision", "risk_types", "severity",
    "reason", "reviewer", "disagreement", "excluded", "complete",
]  # fmt: skip


def parse(text):
    return list(csv.reader(io.StringIO(text, newline="")))


def test_csv_has_the_agreed_columns_and_no_file_text():
    assert formats.CSV_HEADER == HEADER
    row = formats.csv_row({**SAMPLE, "excluded": False, "complete": True}, "skills/review.md")
    assert parse(row) == [
        [
            "2026-12-21", "acme/skills", "7", "skills/review.md", "allow", "risky",
            "data-exfiltration", "high", "Sends the notes to an outside host", "Ada",
            "scanner-missed", "false", "true",
        ]
    ]  # fmt: skip


@pytest.mark.parametrize("lead", ["=", "+", "-", "@", "\t", "\r"])
def test_csv_cells_that_start_like_a_formula_are_escaped(lead):
    dangerous = {**SAMPLE, "reason": f"{lead}HYPERLINK(1)", "reviewer_name": f"{lead}cmd|calc"}
    (cells,) = parse(formats.csv_row(dangerous, f"{lead}evil.md"))
    for index in (3, 8, 9):
        assert cells[index].startswith("'" + lead), cells[index]


def test_csv_quotes_commas_quotes_and_line_breaks_in_cells():
    (cells,) = parse(formats.csv_row({**SAMPLE, "reason": 'a, "b"\nc'}, "x.md"))
    assert cells[8] == 'a, "b"\nc'


def test_csv_without_a_decided_pull_request_leaves_the_cell_empty():
    (cells,) = parse(formats.csv_row({**SAMPLE, "pr_number": None}, "x.md"))
    assert cells[2] == ""


def test_the_csv_header_row_is_plain():
    assert parse(formats.csv_header()) == [HEADER]


# --- full record --------------------------------------------------------------------------


def test_the_full_record_is_one_line_written_in_pieces():
    pieces = list(
        formats.full_chunks(
            {"id": "s1", "reason": "a\u2028b"},
            iter([{"path": "a.md", "text": "x"}, {"path": "b.md", "text": None}]),
        )
    )
    assert len(pieces) == 4
    line = "".join(pieces)
    assert len(line.splitlines()) == 1
    assert json.loads(line) == {
        "id": "s1",
        "reason": "a\u2028b",
        "files": [{"path": "a.md", "text": "x"}, {"path": "b.md", "text": None}],
    }


def test_a_full_record_without_files_has_an_empty_list():
    assert json.loads("".join(formats.full_chunks({"id": "s1"}, iter([])))) == {
        "id": "s1",
        "files": [],
    }


# --- filters ------------------------------------------------------------------------------


def test_no_filters_means_an_empty_filter_object():
    assert TrainingFilters().to_rpc() == {}


def test_filters_become_the_stored_shape_with_inclusive_utc_dates():
    filters = TrainingFilters(
        decision="risky",
        risk_type="data-exfiltration",
        severity="high",
        disagreements_only=True,
        repository_id="5b0e3c2a-8d4f-4a39-9a43-3f6f4e2a1b10",
        reviewer_id="6b0e3c2a-8d4f-4a39-9a43-3f6f4e2a1b10",
        from_date="2026-12-01",
        to_date="2026-12-31",
    )
    assert filters.to_rpc() == {
        "decision": "risky",
        "risk_type": "data-exfiltration",
        "severity": "high",
        "disagreements_only": True,
        "repository_id": "5b0e3c2a-8d4f-4a39-9a43-3f6f4e2a1b10",
        "reviewer_id": "6b0e3c2a-8d4f-4a39-9a43-3f6f4e2a1b10",
        "decided_from": "2026-12-01T00:00:00+00:00",
        "decided_before": "2027-01-01T00:00:00+00:00",
    }


def test_the_last_possible_day_is_an_open_upper_bound_not_an_overflow():
    from datetime import date

    assert TrainingFilters(to_date=date.max).to_rpc() == {}
    assert TrainingFilters(from_date=date.min).to_rpc() == {
        "decided_from": "0001-01-01T00:00:00+00:00"
    }


@pytest.mark.parametrize(
    "values",
    [
        {"decision": "maybe"},
        {"severity": "urgent"},
        {"risk_type": "Not A Key!"},
        {"repository_id": "not-a-uuid"},
        {"from_date": "yesterday"},
        {"from_date": "2026-12-31", "to_date": "2026-12-01"},
    ],
)
def test_bad_filters_are_rejected(values):
    with pytest.raises(ValidationError):
        TrainingFilters(**values)


# --- cursor -------------------------------------------------------------------------------


def test_the_list_cursor_round_trips_and_rejects_garbage():
    from fastapi import HTTPException

    from policydesk_api.services import training_data

    row = {"decided_at": "2026-12-21T10:00:00.123456+00:00", "id": SAMPLE["id"]}
    cursor = training_data.encode_cursor(row)
    assert training_data.decode_cursor(cursor) == (row["decided_at"], row["id"])
    for bad in ("not-base64!!", "YWJj", ""):
        with pytest.raises(HTTPException) as error:
            training_data.decode_cursor(bad)
        assert error.value.status_code == 422


# --- API contract -------------------------------------------------------------------------


def test_read_routes_publish_a_typed_openapi_contract():
    paths = api_app.openapi()["paths"]
    for path, method in [
        (f"{BASE}/training-samples", "get"),
        (f"{BASE}/training-samples/summary", "get"),
        (f"{BASE}/training-samples/{{sample_id}}", "get"),
        (f"{BASE}/training-samples/{{sample_id}}/files/{{file_id}}", "get"),
        (f"{BASE}/training-downloads", "get"),
        (f"{BASE}/training-data/download", "get"),
    ]:
        assert method in paths[path], path
        assert 403 in {int(code) for code in paths[path][method]["responses"]}, path
    download = paths[f"{BASE}/training-data/download"]["get"]["responses"]
    assert {"200", "413", "429"} <= set(download)
    assert "text/csv" in download["200"]["content"]
    assert "application/x-ndjson" in download["200"]["content"]


# --- the stream reports how it ended --------------------------------------------------------


class _User:
    id = "user-1"
    supabase = object()


@pytest.fixture
def stream_env(monkeypatch):
    from policydesk_api.services import training_data

    finished = []
    monkeypatch.setattr(
        training_data.repository,
        "finish_download",
        lambda admin, download_id, status, samples, examples, sent_bytes: finished.append(
            (download_id, status, samples, examples, sent_bytes)
        ),
    )
    monkeypatch.setattr(training_data, "get_admin_client", lambda: object())
    return training_data, finished


def _run(training_data, chunks):
    def fake(user, workspace_id, fmt, filters, system, sent):
        for chunk in chunks:
            sent.samples += 1
            yield chunk() if callable(chunk) else chunk

    training_data._chunks = fake
    return training_data._stream(_User(), "w", "csv", {}, "", "d1")


def test_a_finished_stream_is_logged_completed_with_what_was_sent(stream_env):
    training_data, finished = stream_env
    assert list(_run(training_data, ["ab", "cd"])) == [b"ab", b"cd"]
    assert finished == [("d1", "completed", 2, 0, 4)]


def test_a_stream_that_breaks_is_logged_failed_and_the_error_is_not_swallowed(stream_env):
    training_data, finished = stream_env

    def boom():
        raise RuntimeError("secret file text in the message")

    with pytest.raises(RuntimeError):
        list(_run(training_data, ["ab", boom]))
    assert finished == [("d1", "failed", 2, 0, 2)]


def test_a_client_that_goes_away_leaves_a_failed_entry(stream_env):
    training_data, finished = stream_env
    stream = _run(training_data, ["ab", "cd"])
    next(stream)
    stream.close()
    assert [entry[1] for entry in finished] == ["failed"]


def test_a_stream_over_the_byte_limit_stops_and_is_logged_failed(stream_env, monkeypatch):
    training_data, finished = stream_env
    monkeypatch.setenv("POLICYDESK_TRAINING_DOWNLOAD_MAX_BYTES", "3")
    training_data.app_settings.cache_clear()
    try:
        with pytest.raises(training_data._DownloadTooLarge):
            list(_run(training_data, ["ab", "cd"]))
    finally:
        training_data.app_settings.cache_clear()
    # Only what was actually yielded is counted: "ab" went out, "cd" was refused.
    assert finished == [("d1", "failed", 2, 0, 2)]


def test_error_logs_never_carry_the_error_message(stream_env, caplog):
    training_data, _ = stream_env

    def boom():
        raise RuntimeError("Remember the secret handshake.")

    with pytest.raises(RuntimeError):
        list(_run(training_data, [boom]))
    assert "secret handshake" not in caplog.text
