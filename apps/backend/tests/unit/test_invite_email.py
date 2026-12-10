"""Which addresses an admin can invite."""

import time

import pytest
from fastapi import HTTPException

from policydesk_api.services import workspace_members as members
from tests.unit.conftest import make_user

BAD_EMAIL = "Enter a valid email address."
BAD_ROLE = "Choose either admin or member."
DOMAIN = "@example.com"
LONGEST = "a" * (254 - len(DOMAIN)) + DOMAIN


def refusal(email: str | None) -> str:
    """The role is deliberately wrong, so an accepted address is refused for that instead."""
    with pytest.raises(HTTPException) as refused:
        members._invite(None, "w", make_user(), email, "owner")
    assert refused.value.status_code == 422
    return refused.value.detail


@pytest.mark.parametrize(
    "email",
    [
        "ada@example.com",
        "  Ada.Lovelace+review@Sub.Example.CO.TH  ",
        "jane_doe-1%x@my-host.example.com",
        "a@b.c",
        "ผู้ใช้@ตัวอย่าง.ไทย",
        LONGEST,
    ],
    ids=["plain", "spaces-and-case", "punctuation", "shortest", "thai", "longest"],
)
def test_a_valid_address_is_accepted(email):
    assert refusal(email) == BAD_ROLE


@pytest.mark.parametrize(
    "email",
    [
        None,
        "",
        "   ",
        "ada",
        "ada@",
        "@example.com",
        "ada@example",
        "ada@.com",
        "ada@example.",
        "ada@@example.com",
        "ada@exa@mple.com",
        "user@a..b",
        "a@b..com",
        "a<b>@c.d",
        "ada lovelace@example.com",
        "ada@exam ple.com",
        "ada@example.com\nbcc@example.com",
        "ada @example.com",
    ],
)
def test_a_malformed_address_is_refused(email):
    assert refusal(email) == BAD_EMAIL


def test_an_address_longer_than_a_mailbox_can_be_is_refused():
    assert refusal("a" + LONGEST) == BAD_EMAIL


@pytest.mark.parametrize(
    "email",
    ["a@" + "!." * 50_000 + " ", "!@" + "!." * 50_000 + "@", "a@" + "." * 100_000 + "@"],
    ids=["trailing-space", "second-at", "dots"],
)
def test_a_pathological_address_is_refused_quickly(email):
    started = time.perf_counter()

    assert refusal(email) == BAD_EMAIL
    assert time.perf_counter() - started < 0.5
