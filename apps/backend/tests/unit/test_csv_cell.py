"""The cell helper both CSV downloads use: no value may start a spreadsheet formula."""

import pytest

from policydesk_api.services.training_formats import csv_cell

FULL_WIDTH = ["\uff1d", "\uff0b", "\uff0d", "\uff20"]  # = + - @


@pytest.mark.parametrize("start", ["=", "+", "-", "@", "\t", "\r", "\n", *FULL_WIDTH])
def test_a_value_that_would_start_a_formula_is_quoted_as_text(start):
    assert csv_cell(f"{start}1+1") == f"'{start}1+1"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("x;=1+1", "x;'=1+1"),
        ("x; =1+1", "x; '=1+1"),
        ("x\n=1+1", "x\n'=1+1"),
        ("x\r\n+1", "x\r\n'+1"),
        ("x\t@sum", "x\t'@sum"),
        ("x;\uff1d1", "x;'\uff1d1"),
        ("=a;-b", "'=a;'-b"),
    ],
)
def test_a_formula_after_a_separator_or_line_break_is_quoted_too(value, expected):
    assert csv_cell(value) == expected


@pytest.mark.parametrize("value", ["a=1", "well-known", "me@example.com", "a; b", "line\nnext", ""])
def test_ordinary_text_is_unchanged(value):
    assert csv_cell(value) == value
