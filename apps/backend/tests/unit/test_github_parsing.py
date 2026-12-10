"""GitHub's JSON turned into Policy Desk's records."""

import pytest

from policydesk_api.integrations import github
from tests.support import github_data as data


def test_an_organization_installation():
    parsed = github.parse_installation(data.installation(5, "acme", suspended_at=None))

    assert parsed == github.Installation(
        id=5, account_login="acme", account_type="Organization", suspended=False
    )


@pytest.mark.parametrize(
    "account", [{"login": "me", "type": "User"}, {"login": "me", "type": "Bot"}, None]
)
def test_anything_but_an_organization_is_a_user(account):
    assert github.parse_installation({"id": "5", "account": account}).account_type == "User"


def test_a_suspended_installation():
    assert github.parse_installation(
        data.installation(suspended_at="2026-01-01T00:00:00Z")
    ).suspended


def test_a_repository():
    parsed = github.parse_repository(data.repository(10, "api", "acme"))

    assert (parsed.full_name, parsed.owner, parsed.default_branch, parsed.is_private) == (
        "acme/api",
        "acme",
        "main",
        True,
    )


def test_an_empty_repository_has_no_default_branch():
    assert github.parse_repository(data.repository(default_branch=None)).default_branch == ""


@pytest.mark.parametrize(
    ("changes", "state"),
    [
        ({"state": "open"}, "open"),
        ({"state": "closed"}, "closed"),
        ({"state": "closed", "merged_at": "2026-01-03T00:00:00Z"}, "merged"),
    ],
)
def test_pull_request_state(changes, state):
    assert github.parse_pull_request(data.pull_request(**changes)).state == state


def test_a_pull_request_with_missing_optional_parts():
    parsed = github.parse_pull_request(
        data.pull_request(body=None, title=None, user=None, head=None, base=None, draft=None)
    )

    assert (parsed.title, parsed.body, parsed.author_login, parsed.author_avatar_url) == (
        "",
        "",
        "",
        None,
    )
    assert (parsed.source_branch, parsed.target_branch, parsed.head_sha, parsed.is_draft) == (
        "",
        "",
        "",
        False,
    )


@pytest.mark.parametrize(
    ("github_status", "status"),
    [
        ("added", "added"),
        ("copied", "added"),
        ("removed", "removed"),
        ("renamed", "renamed"),
        ("modified", "modified"),
        ("changed", "modified"),
        (None, "modified"),
    ],
)
def test_file_status(github_status, status):
    assert github.parse_changed_file(data.changed_file(status=github_status)).status == status


def test_a_binary_file_has_no_patch():
    parsed = github.parse_changed_file({"filename": "logo.png", "status": "added"})

    assert (parsed.patch, parsed.blob_sha, parsed.additions, parsed.changes) == (None, None, 0, 0)
