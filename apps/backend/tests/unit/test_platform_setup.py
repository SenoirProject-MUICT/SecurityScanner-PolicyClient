"""First-run setup and the Platform owner role, with the database row faked in memory.

The real row, its lock and the concurrent claim are proven in tests/integration/test_platform_setup.py.
"""

import itertools
import logging
import re
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from policydesk_api import platform_cli
from policydesk_api.api.dependencies import PlatformOwner, get_current_user
from policydesk_api.main import app
from policydesk_api.repositories import platform_setup as repository
from policydesk_api.services import platform_setup as setup
from tests.unit.conftest import make_user

SETUP = "/api/v1/setup"
VERIFY = "/api/v1/setup/verify-code"
CLAIM = "/api/v1/setup/claim"
PLATFORM_ME = "/api/v1/platform/me"
CODE_PATTERN = re.compile(r"^[A-HJ-KM-NP-Z2-9]{4}(-[A-HJ-KM-NP-Z2-9]{4}){3}$")


class FakeRow:
    """The single platform_setup row, with the claim rules of the SQL function."""

    def __init__(self) -> None:
        self.owner_id: str | None = None
        self.code_hash: str | None = None
        self.expires_at: datetime | None = None
        self.claims: list[tuple[str, str]] = []

    def read(self) -> repository.SetupRow:
        return repository.SetupRow(self.owner_id, self.code_hash, self.expires_at)

    def store_code(self, code_hash: str, expires_at: datetime, reset_owner: bool) -> bool:
        if self.owner_id and not reset_owner:
            return False
        if reset_owner:
            self.owner_id = None
        self.code_hash, self.expires_at = code_hash, expires_at
        return True

    def claim(self, user_id: str, code_hash: str) -> str:
        self.claims.append((user_id, code_hash))
        if self.owner_id:
            return "completed"
        if (
            code_hash != self.code_hash
            or not self.expires_at
            or self.expires_at <= datetime.now(UTC)
        ):
            return "invalid"
        self.owner_id, self.code_hash, self.expires_at = user_id, None, None
        return "claimed"


@pytest.fixture
def row(monkeypatch) -> FakeRow:
    fake = FakeRow()
    monkeypatch.setattr(repository, "read", fake.read)
    monkeypatch.setattr(repository, "store_code", fake.store_code)
    monkeypatch.setattr(repository, "claim", fake.claim)
    monkeypatch.setattr(repository, "accounts_exist", lambda: False)
    return fake


@pytest.fixture
def code(row) -> str:
    issued = setup.issue_code()
    assert issued
    return issued


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def signed_in_as(user_id: str) -> None:
    app.dependency_overrides[get_current_user] = lambda: make_user(user_id)


# --- the code ---


def test_a_setup_code_is_four_groups_without_look_alike_characters():
    codes = {setup.generate_code() for _ in range(200)}
    assert len(codes) == 200
    assert all(CODE_PATTERN.fullmatch(code) for code in codes)


def test_the_code_hash_ignores_case_spaces_and_dashes():
    assert setup.hash_code("abcd-efgh-jkmn-pqrs") == setup.hash_code(" ABCDEFGH JKMN PQRS ")
    assert re.fullmatch(r"[0-9a-f]{64}", setup.hash_code("ABCD-EFGH-JKMN-PQRS"))


def test_only_the_hash_of_an_issued_code_is_stored(row):
    code = setup.issue_code()
    assert row.code_hash == setup.hash_code(code)
    assert code not in str(vars(row))
    assert row.expires_at - datetime.now(UTC) > timedelta(hours=23)


def test_no_code_is_issued_once_setup_is_completed(row):
    row.owner_id = "owner-1"
    assert setup.issue_code() is None
    assert row.code_hash is None


# --- GET /setup ---


def test_setup_status_says_required_until_someone_claims(client, row):
    response = client.get(SETUP)
    assert response.status_code == 200
    assert response.json() == {"setupRequired": True}


def test_setup_endpoints_are_gone_after_the_claim(client, row, code):
    row.owner_id = "owner-1"
    signed_in_as("user-2")
    assert client.get(SETUP).status_code == 404
    assert client.post(VERIFY, json={"code": code}).status_code == 404
    assert client.post(CLAIM, json={"code": code}).status_code == 404


# --- POST /setup/verify-code ---


def test_the_right_code_is_accepted(client, code):
    response = client.post(VERIFY, json={"code": code.lower()})
    assert (response.status_code, response.json()) == (200, {"hasAccounts": False})


def test_the_right_code_tells_whether_accounts_exist(client, code, monkeypatch):
    monkeypatch.setattr(repository, "accounts_exist", lambda: True)
    assert client.post(VERIFY, json={"code": code}).json() == {"hasAccounts": True}


def test_accounts_are_not_looked_up_without_a_valid_code(client, code, monkeypatch):
    def refuse():
        raise AssertionError("accounts were looked up")

    monkeypatch.setattr(repository, "accounts_exist", refuse)
    for offered in ("AAAA-BBBB-CCCC-DDDD", ""):
        response = client.post(VERIFY, json={"code": offered or "x"})
        assert response.status_code == 400
        assert "hasAccounts" not in response.text


def test_a_wrong_code_is_refused(client, code):
    response = client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"})
    assert response.status_code == 400
    assert response.json()["detail"] == setup.WRONG_CODE


def test_an_expired_code_is_refused(client, row, code):
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    assert client.post(VERIFY, json={"code": code}).status_code == 400


def test_before_any_code_is_issued_nothing_is_accepted(client, row):
    assert client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"}).status_code == 400


def test_wrong_codes_are_rate_limited_per_address(client, code):
    for _ in range(10):
        assert client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"}).status_code == 400
    limited = client.post(VERIFY, json={"code": code})
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) > 0


def _exhaust_total_limit(client, monkeypatch):
    """100 wrong codes, each from a different address, so no single address is limited."""
    addresses = itertools.count()
    monkeypatch.setattr(setup, "_address_key", lambda address: f"setup:address:{next(addresses)}")
    for _ in range(100):
        assert client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"}).status_code == 400


def test_wrong_codes_are_rate_limited_in_total(client, code, monkeypatch):
    _exhaust_total_limit(client, monkeypatch)
    limited = client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"})
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) > 0


def test_the_total_limit_never_locks_out_the_right_code(client, row, code, monkeypatch):
    # Guessers spread over many addresses must not be able to block the person at the terminal.
    _exhaust_total_limit(client, monkeypatch)
    assert client.post(VERIFY, json={"code": code}).status_code == 200
    signed_in_as("user-1")
    assert client.post(CLAIM, json={"code": code}).status_code == 200
    assert row.owner_id == "user-1"


def test_a_limited_address_is_refused_even_with_the_right_code(client, code):
    for _ in range(10):
        client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"})
    assert client.post(VERIFY, json={"code": code}).status_code == 429


def test_the_code_is_never_written_to_the_logs(client, code, caplog):
    caplog.set_level(logging.DEBUG)
    client.post(VERIFY, json={"code": code})
    client.post(VERIFY, json={"code": "AAAA-BBBB-CCCC-DDDD"})
    signed_in_as("user-1")
    client.post(CLAIM, json={"code": code})
    assert code not in caplog.text
    assert setup.hash_code(code) not in caplog.text
    assert "AAAA-BBBB-CCCC-DDDD" not in caplog.text


# --- POST /setup/claim ---


def test_claiming_needs_a_signed_in_user(client, code):
    assert client.post(CLAIM, json={"code": code}).status_code == 401


def test_the_first_claim_makes_that_user_the_platform_owner(client, row, code):
    signed_in_as("user-1")
    response = client.post(CLAIM, json={"code": code})
    assert response.status_code == 200, response.text
    assert response.json() == {"isPlatformOwner": True, "setupCompleted": True}
    assert row.owner_id == "user-1"


def test_a_wrong_code_never_reaches_the_database(client, row, code):
    signed_in_as("user-1")
    assert client.post(CLAIM, json={"code": "AAAA-BBBB-CCCC-DDDD"}).status_code == 400
    assert row.claims == []
    assert row.owner_id is None


def test_a_claim_that_loses_the_race_gets_404(client, row, code, monkeypatch):
    # The code checked out, but another claim won the row lock first.
    signed_in_as("user-2")
    monkeypatch.setattr(repository, "claim", lambda user_id, code_hash: "completed")
    assert client.post(CLAIM, json={"code": code}).status_code == 404


def test_a_code_rotated_between_check_and_claim_is_refused(client, row, code, monkeypatch):
    signed_in_as("user-2")
    monkeypatch.setattr(repository, "claim", lambda user_id, code_hash: "invalid")
    assert client.post(CLAIM, json={"code": code}).status_code == 400


# --- the Platform owner role ---


def test_platform_me_tells_the_owner_they_are_the_owner(client, row):
    row.owner_id = "owner-1"
    signed_in_as("owner-1")
    assert client.get(PLATFORM_ME).json() == {"isPlatformOwner": True, "setupCompleted": True}


def test_platform_me_tells_anyone_else_they_are_not(client, row):
    signed_in_as("user-2")
    assert client.get(PLATFORM_ME).json() == {"isPlatformOwner": False, "setupCompleted": False}
    row.owner_id = "owner-1"
    assert client.get(PLATFORM_ME).json() == {"isPlatformOwner": False, "setupCompleted": True}


def test_platform_me_needs_a_signed_in_user(client, row):
    assert client.get(PLATFORM_ME).status_code == 401


@pytest.fixture
def owner_only():
    """A stand-in for a future Administration endpoint."""
    guarded = FastAPI()

    @guarded.get("/admin-thing")
    def thing(user: PlatformOwner):
        return {"id": user.id}

    return guarded


@pytest.mark.parametrize("owner", [None, "owner-1"])
def test_require_platform_owner_refuses_everyone_else(owner_only, row, owner):
    row.owner_id = owner
    owner_only.dependency_overrides[get_current_user] = lambda: make_user("user-2")
    response = TestClient(owner_only).get("/admin-thing")
    assert response.status_code == 403


def test_require_platform_owner_lets_the_owner_in(owner_only, row):
    row.owner_id = "owner-1"
    owner_only.dependency_overrides[get_current_user] = lambda: make_user("owner-1")
    assert TestClient(owner_only).get("/admin-thing").json() == {"id": "owner-1"}


# --- the terminal commands ---


def test_setup_code_command_prints_a_code_that_works(row, capsys):
    assert platform_cli.main(["setup-code"]) == 0
    printed = capsys.readouterr().out
    code = CODE_PATTERN.search(printed.replace(" ", "")) or re.search(
        r"[A-Z2-9]{4}(-[A-Z2-9]{4}){3}", printed
    )
    assert code, printed
    assert row.code_hash == setup.hash_code(code[0])


def test_setup_code_command_is_quiet_once_setup_is_completed(row, capsys):
    row.owner_id = "owner-1"
    assert platform_cli.main(["setup-code"]) == 0
    assert capsys.readouterr().out == ""
    assert row.code_hash is None


def test_reset_owner_command_removes_the_owner_and_prints_a_new_code(row, capsys):
    row.owner_id = "owner-1"
    assert platform_cli.main(["reset-owner", "--yes"]) == 0
    printed = capsys.readouterr().out
    code = re.search(r"[A-Z2-9]{4}(-[A-Z2-9]{4}){3}", printed)
    assert row.owner_id is None
    assert code and row.code_hash == setup.hash_code(code[0])


def test_reset_owner_command_asks_for_confirmation(row, capsys, monkeypatch):
    row.owner_id = "owner-1"
    monkeypatch.setattr("builtins.input", lambda prompt="": "no")
    assert platform_cli.main(["reset-owner"]) == 1
    assert row.owner_id == "owner-1"


def test_setup_code_command_reports_a_missing_table_in_one_line(monkeypatch, capsys):
    def missing(*args):
        raise RuntimeError("relation does not exist")

    monkeypatch.setattr(repository, "store_code", missing)
    assert platform_cli.main(["setup-code"]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.strip() == "Could not reach the platform_setup table: RuntimeError."
