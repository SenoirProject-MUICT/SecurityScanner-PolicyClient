"""Which addresses an admin can invite."""

import time

import pytest
from pydantic import ValidationError

from policydesk_api.schemas.email_invites import Create

DOMAIN = "@example.com"
LONGEST = "a" * (254 - len(DOMAIN)) + DOMAIN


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
    assert Create(email=email, delivery="copy").email.lower() == email.strip().lower()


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
    ],
)
def test_a_malformed_address_is_refused(email):
    with pytest.raises(ValidationError):
        Create(email=email, delivery="copy")


def test_an_address_longer_than_a_mailbox_can_be_is_refused():
    with pytest.raises(ValidationError):
        Create(email="a" + LONGEST, delivery="copy")


@pytest.mark.parametrize(
    "email",
    ["a@" + "!." * 50_000 + " ", "!@" + "!." * 50_000 + "@", "a@" + "." * 100_000 + "@"],
    ids=["trailing-space", "second-at", "dots"],
)
def test_a_pathological_address_is_refused_quickly(email):
    started = time.perf_counter()

    with pytest.raises(ValidationError):
        Create(email=email, delivery="copy")
    assert time.perf_counter() - started < 0.5
