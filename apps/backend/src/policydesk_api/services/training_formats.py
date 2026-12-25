"""Download formats for training data: one example per file, the human answer as the label.

All functions are pure and return one line (or one chunk) at a time, so a download can stream
without holding the whole export in memory. File text is exported exactly as captured.
"""

import csv
import io
import json
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from typing import Any

# Characters that some JSON Lines readers treat as a line break even though JSON does not.
_LINE_BREAKS = {
    ord(char): f"\\u{ord(char):04x}"
    for char in ("\x0b", "\x0c", "\x1c", "\x1d", "\x1e", "\x85", " ", " ")
}

_NDJSON = "application/x-ndjson; charset=utf-8"


@dataclass(frozen=True)
class Format:
    content_type: str
    extension: str
    fine_tuning: bool
    """Fine-tuning formats leave out excluded and incomplete samples."""


FORMATS = {
    "messages": Format(_NDJSON, "jsonl", True),
    "sharegpt": Format(_NDJSON, "jsonl", True),
    "alpaca": Format(_NDJSON, "jsonl", True),
    "csv": Format("text/csv; charset=utf-8", "csv", False),
    "full": Format(_NDJSON, "jsonl", False),
}


def filename(name: str, day: str) -> str:
    """A fixed, safe name: only the format key and a date, never user text."""
    middle = "" if name == "csv" else f"-{name}"
    return f"training-data{middle}-{day}.{FORMATS[name].extension}"


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).translate(_LINE_BREAKS)


def dumps_line(value: Any) -> str:
    return _dumps(value) + "\n"


def instruction(risk_types: list[dict], version: int) -> str:
    listed = "\n".join(
        f"- {item['key']}: {item['name']}. {item.get('definition') or ''}".rstrip()
        for item in risk_types
    )
    return (
        "You review one file of an AI agent skill or knowledge base for security risks. "
        'Reply with only a JSON object: {"decision": "safe" or "risky", "risk_types": [keys], '
        '"severity": "info", "low", "medium", "high" or "critical", "reason": short text}. '
        'Use an empty "risk_types" list when the decision is "safe". '
        f"Risk types (list version {version}):\n{listed}"
    )


def label_json(sample: dict) -> str:
    return json.dumps(
        {
            "decision": sample["decision"],
            "risk_types": list(sample["risk_type_keys"]),
            "severity": sample["severity"],
            "reason": sample["reason"],
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )


def _user(path: str, text: str) -> str:
    return f"File: {path}\n\n{text}"


def chat_line(system: str, sample: dict, path: str, text: str) -> str:
    return dumps_line(
        {
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": _user(path, text)},
                {"role": "assistant", "content": label_json(sample)},
            ]
        }
    )


def sharegpt_line(system: str, sample: dict, path: str, text: str) -> str:
    return dumps_line(
        {
            "conversations": [
                {"from": "system", "value": system},
                {"from": "human", "value": _user(path, text)},
                {"from": "gpt", "value": label_json(sample)},
            ]
        }
    )


def alpaca_line(system: str, sample: dict, path: str, text: str) -> str:
    return dumps_line(
        {"instruction": system, "input": _user(path, text), "output": label_json(sample)}
    )


def full_chunks(record: dict, files: Iterable[dict]) -> Iterator[str]:
    """One full record as a single line, written in pieces: the sample first, then its files one
    at a time, so a sample with many large files is never held in memory whole."""
    yield _dumps(record)[:-1] + ',"files":['
    for index, file in enumerate(files):
        yield ("," if index else "") + _dumps(file)
    yield "]}\n"


FINE_TUNING_LINES = {"messages": chat_line, "sharegpt": sharegpt_line, "alpaca": alpaca_line}

CSV_HEADER = [
    "date", "repo", "pr", "file", "scanner_verdict", "human_decision", "risk_types", "severity",
    "reason", "reviewer", "disagreement", "excluded", "complete",
]  # fmt: skip

# The characters a spreadsheet reads as the start of a formula, with their full-width forms.
_FORMULA_CHARS = "=+-@\uff1d\uff0b\uff0d\uff20"
_FORMULA_STARTS = (*_FORMULA_CHARS, "\t", "\r", "\n")
# A spreadsheet that splits on semicolons or tabs, or a line break, starts a new cell mid-value.
_FORMULA_INSIDE = re.compile(rf"([;\t\r\n] *)(?=[{re.escape(_FORMULA_CHARS)}])")


def csv_cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    text = _FORMULA_INSIDE.sub(r"\1'", str(value))
    return "'" + text if text.startswith(_FORMULA_STARTS) else text


def csv_line(cells: list[str]) -> str:
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="\r\n").writerow(cells)
    return buffer.getvalue()


def csv_header() -> str:
    return csv_line(CSV_HEADER)


def csv_row(sample: dict, path: str) -> str:
    return csv_line(
        [
            csv_cell(str(sample["decided_at"])[:10]),
            csv_cell(sample["repository_full_name"]),
            csv_cell(sample.get("pr_number")),
            csv_cell(path),
            csv_cell(sample.get("scanner_verdict")),
            csv_cell(sample["decision"]),
            csv_cell(";".join(sample["risk_type_keys"])),
            csv_cell(sample["severity"]),
            csv_cell(sample["reason"]),
            csv_cell(sample.get("reviewer_name")),
            csv_cell(";".join(sample.get("disagreement") or [])),
            csv_cell(sample.get("excluded", False)),
            csv_cell(sample.get("complete", False)),
        ]
    )
