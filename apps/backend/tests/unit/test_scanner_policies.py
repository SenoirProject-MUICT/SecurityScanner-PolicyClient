"""The scanner's fetch-all endpoint and workspace-key access to the paginated policies route.

The database is replaced by in-memory fakes (a key table and a policies table); the real app is
used, so routing, auth order, gzip and the OpenAPI document are the real ones.
"""

import hashlib
import json
import logging
import socket
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import time_machine
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api import api_key_auth
from policydesk_api.api.v1.routes import external_policies as external_routes
from policydesk_api.api.v1.routes import scanner_policies as scanner_routes
from policydesk_api.core import api_keys as keys
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import get_api_key_usage_limiter
from policydesk_api.main import app
from policydesk_api.repositories import api_keys as key_repository
from policydesk_api.repositories import policies as policy_repository
from policydesk_api.repositories.pagination import ResponseTooLargeError, TooManyRowsError
from policydesk_api.services import policies as policies_service
from policydesk_api.services import scanner_policies as scanner_service

WS = str(uuid.uuid4())
OTHER_WS = str(uuid.uuid4())
TODAY = "2026-12-20"
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)
B = f"/api/v1/workspaces/{WS}/scanner/policies"
A = f"/api/v1/workspaces/{WS}/policies"


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    """Nothing here may open a socket: a 401 must mean the code refused the credential."""
    attempts: list[object] = []

    def record(self, *args):
        attempts.append(args)
        raise OSError("blocked")

    monkeypatch.setattr(socket.socket, "connect", record)
    yield
    assert attempts == [], f"unexpected network use: {attempts}"


# ---- fakes -------------------------------------------------------------------------------------


class KeyTable:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def add(self, scopes: list[str], workspace: str = WS, **overrides) -> str:
        generated = keys.generate_key()
        self.rows.append(
            {
                "id": str(uuid.uuid4()),
                "workspace_id": workspace,
                "name": "test key",
                "key_hash": generated.key_hash,
                "scopes": scopes,
                "last_used_at": None,
                "expires_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(),
                "revoked_at": None,
                **overrides,
            }
        )
        return generated.plaintext

    def get_by_hash(self, client, key_hash: str) -> dict | None:
        found = [r for r in self.rows if r["key_hash"] == key_hash]
        return dict(found[0]) if found else None

    def touch_last_used(self, client, key_id: str) -> None:
        return None


class PolicyTable:
    """What `repositories.policies` does for these routes, without a database."""

    def __init__(self) -> None:
        self.rows: list[dict] = []
        self.scanner_calls: list[tuple[str, int]] = []
        self.page_calls: list[dict] = []
        self.clients: list[object] = []
        self.byte_limits: list[int | None] = []
        self.too_large = False

    def add(self, policy_id: str, status: str = "active", workspace: str = WS, **overrides) -> dict:
        row = {
            "id": policy_id,
            "workspace_id": workspace,
            "name": f"Policy {policy_id}",
            "description": "Enforce the rule",
            "labels": ["security"],
            "status": status,
            "effective_from": None,
            "effective_until": None,
            "owner_id": "user-1",
            "created_by": "Ada",
            "created_at": "2026-01-01T00:00:00+00:00",
            "updated_at": "2026-01-02T00:00:00+00:00",
            "version": 3,
            "submitted_by": None,
            "submitted_at": None,
            **overrides,
        }
        self.rows.append(row)
        return row

    def list_scanner_policy_rows(
        self, client, workspace_id: str, max_rows: int, max_bytes: int | None = None
    ) -> list[dict]:
        """Deliberately sloppy: it returns every row of every workspace and status, so the tests
        prove the service does not trust its repository for isolation or status rules."""
        self.scanner_calls.append((workspace_id, max_rows))
        self.byte_limits.append(max_bytes)
        if self.too_large:
            raise ResponseTooLargeError(max_bytes or 0)
        self.clients.append(client)
        if len(self.rows) > max_rows:
            raise TooManyRowsError(max_rows)
        return [dict(r) for r in self.rows]

    def list_policy_page(
        self, client, workspace_id, *, status=None, as_of=None, severity=None, limit=50, offset=0
    ):
        self.page_calls.append(
            {"workspace_id": workspace_id, "status": status, "as_of": as_of, "client": client}
        )
        rows = [r for r in self.rows if r["workspace_id"] == workspace_id and r["status"] == status]
        return [dict(r) for r in rows[offset : offset + limit]], len(rows)


@pytest.fixture
def key_table(monkeypatch) -> KeyTable:
    table = KeyTable()
    monkeypatch.setattr(key_repository, "get_by_hash", table.get_by_hash)
    monkeypatch.setattr(key_repository, "touch_last_used", table.touch_last_used)
    monkeypatch.setattr(api_key_auth, "get_admin_client", MagicMock())
    return table


@pytest.fixture
def table(monkeypatch) -> PolicyTable:
    fake = PolicyTable()
    monkeypatch.setattr(
        policy_repository, "list_scanner_policy_rows", fake.list_scanner_policy_rows
    )
    monkeypatch.setattr(policy_repository, "list_policy_page", fake.list_policy_page)
    admin = object()
    monkeypatch.setattr(scanner_service, "get_admin_client", lambda: admin, raising=False)
    monkeypatch.setattr(external_routes, "get_admin_client", lambda: admin, raising=False)
    monkeypatch.setattr(policies_service, "get_admin_client", lambda: admin)
    fake.avatar_lookups = []  # type: ignore[attr-defined]

    def avatars(_admin, items, id_key, out_key):
        fake.avatar_lookups.append(len(items))  # type: ignore[attr-defined]
        return [{**item, out_key: None} for item in items]

    monkeypatch.setattr(policies_service, "add_avatar_urls", avatars)
    fake.admin = admin  # type: ignore[attr-defined]
    return fake


@pytest.fixture
def web() -> TestClient:
    return TestClient(app, base_url="https://testserver")


def bearer(key: str) -> dict:
    return {"Authorization": f"Bearer {key}"}


@pytest.fixture
def scanner_key(key_table) -> str:
    return key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])


@pytest.fixture
def read_key(key_table) -> str:
    return key_table.add([keys.SCOPE_POLICIES_READ])


# ---- endpoint B: content -------------------------------------------------------------------------


def test_a_scanner_key_gets_every_active_and_inactive_policy_ordered_by_id(web, table, scanner_key):
    table.add("p-b")
    table.add("p-a", "inactive")
    table.add("p-c")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["workspaceId"] == WS
    assert body["asOf"] == TODAY
    assert body["count"] == 3
    assert [p["id"] for p in body["policies"]] == ["p-a", "p-b", "p-c"]
    assert set(body) == {"workspaceId", "asOf", "generatedAt", "count", "contentHash", "policies"}
    assert set(body["policies"][0]) == {
        "id",
        "version",
        "name",
        "description",
        "labels",
        "status",
        "severity",
        "enabled",
        "effectiveFrom",
        "effectiveUntil",
        "updatedAt",
    }
    assert body["policies"][1]["version"] == 3


def test_drafts_pending_rejected_and_other_workspaces_never_leave_even_if_the_repository_leaks_them(
    web, table, scanner_key
):
    table.add("p-ok")
    table.add("p-draft", "draft")
    table.add("p-pending", "pending")
    table.add("p-rejected", "rejected")
    table.add("p-other", "active", workspace=OTHER_WS)

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 200
    assert [p["id"] for p in response.json()["policies"]] == ["p-ok"]
    assert response.json()["count"] == 1


def test_enabled_means_active_and_inside_its_date_window_with_inclusive_edges(
    web, table, scanner_key
):
    table.add("p1-open")
    table.add("p2-starts-today", effective_from=TODAY)
    table.add("p3-ends-today", effective_until=TODAY)
    table.add("p4-scheduled", effective_from="2026-12-21")
    table.add("p5-expired", effective_until="2026-12-19")
    table.add("p6-inactive", "inactive")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    enabled = {p["id"]: p["enabled"] for p in response.json()["policies"]}
    assert enabled == {
        "p1-open": True,
        "p2-starts-today": True,
        "p3-ends-today": True,
        "p4-scheduled": False,
        "p5-expired": False,
        "p6-inactive": False,
    }
    statuses = {p["id"]: p["status"] for p in response.json()["policies"]}
    assert statuses["p6-inactive"] == "inactive" and statuses["p4-scheduled"] == "active"


def test_on_defaults_to_utc_today(web, table, scanner_key):
    table.add("p1", effective_from="2026-12-20")
    with time_machine.travel(NOW, tick=False):
        response = web.get(B, headers=bearer(scanner_key))

    assert response.json()["asOf"] == "2026-12-20"
    assert response.json()["policies"][0]["enabled"] is True


@pytest.mark.parametrize("bad", ["not-a-date", "2026-13-01", "20261220"])
def test_a_bad_on_date_is_a_422(web, table, scanner_key, bad):
    assert web.get(B, params={"on": bad}, headers=bearer(scanner_key)).status_code == 422


def test_the_repository_is_asked_for_the_keys_own_workspace_with_the_row_limit(
    web, table, scanner_key
):
    web.get(B.replace(WS, WS.upper()), params={"on": TODAY}, headers=bearer(scanner_key))

    assert table.scanner_calls == [(WS, scanner_service.MAX_POLICIES)]
    assert table.clients == [table.admin]  # type: ignore[attr-defined]


def test_the_repository_is_given_the_byte_limit_so_it_can_stop_reading_early(
    web, table, scanner_key, monkeypatch
):
    web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))
    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", 12345)
    web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert table.byte_limits == [1_572_864, 12345]


def test_a_snapshot_the_repository_refuses_as_too_large_is_a_413_in_mebibytes(
    web, table, scanner_key
):
    table.too_large = True

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 413
    assert response.json() == {
        "detail": "This workspace has more policies than one response can hold "
        "(limit 1.5 MiB). Use the paginated endpoint."
    }


def test_the_limits_are_the_agreed_ones():
    assert scanner_service.MAX_POLICIES == 5000
    assert scanner_service.MAX_RESPONSE_BYTES == 1_572_864  # 1.5 MiB, under the scanner's 2 MiB


def test_descriptions_keep_their_unicode_and_are_not_escaped(web, table, scanner_key):
    table.add("p1", description="ห้ามใช้รหัสผ่านซ้ำ ✓")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.json()["policies"][0]["description"] == "ห้ามใช้รหัสผ่านซ้ำ ✓"
    assert "ห้ามใช้รหัสผ่านซ้ำ".encode() in response.content


# ---- endpoint B: hash and ETag -------------------------------------------------------------------


def canonical_hash(as_of: str, policies: list[dict]) -> str:
    """The scanner's canonicalisation: sorted keys, compact separators, no ASCII escaping."""
    text = json.dumps(
        {"asOf": as_of, "policies": policies},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_the_content_hash_is_the_sha256_of_the_canonical_json_of_as_of_and_policies(
    web, table, scanner_key
):
    table.add("p1", description="ห้าม é")
    table.add("p2", "inactive")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))
    body = response.json()

    assert body["contentHash"] == canonical_hash(TODAY, body["policies"])
    assert response.headers["etag"] == f'W/"{body["contentHash"]}"'


def test_the_hash_ignores_generated_at_and_is_stable_between_calls(web, table, scanner_key):
    table.add("p1")
    with time_machine.travel(NOW, tick=False):
        first = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).json()
    with time_machine.travel(NOW + timedelta(hours=3), tick=False):
        second = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).json()

    assert first["generatedAt"] != second["generatedAt"]
    assert first["contentHash"] == second["contentHash"]
    assert first["policies"] == second["policies"]


def test_the_hash_does_not_depend_on_the_order_the_repository_returns_rows(web, table, scanner_key):
    table.add("p-b")
    table.add("p-a")
    first = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).json()
    table.rows.reverse()
    second = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).json()

    assert first["contentHash"] == second["contentHash"]
    assert [p["id"] for p in second["policies"]] == ["p-a", "p-b"]


@pytest.mark.parametrize(
    "change",
    [
        {"name": "Renamed"},
        {"description": "Changed"},
        {"version": 4},
        {"status": "inactive"},
        {"labels": ["other"]},
        {"effective_until": "2026-12-25"},
        {"updated_at": "2026-12-19T00:00:00+00:00"},
    ],
)
def test_the_hash_changes_when_a_policy_changes(web, table, scanner_key, change):
    row = table.add("p1")
    before = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).json()["contentHash"]
    row.update(change)

    after = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).json()["contentHash"]

    assert after != before


def test_the_hash_changes_when_the_date_window_flips_a_policy_without_any_edit(
    web, table, scanner_key
):
    table.add("p1", effective_until="2026-12-20")

    today = web.get(B, params={"on": "2026-12-20"}, headers=bearer(scanner_key)).json()
    tomorrow = web.get(B, params={"on": "2026-12-21"}, headers=bearer(scanner_key)).json()

    assert today["policies"][0]["enabled"] is True
    assert tomorrow["policies"][0]["enabled"] is False
    assert today["contentHash"] != tomorrow["contentHash"]


def test_caching_headers_are_private_and_vary_on_authorization(web, table, scanner_key):
    table.add("p1")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.headers["cache-control"] == "private, no-cache"
    vary = {v.strip().lower() for v in response.headers["vary"].split(",")}
    assert {"authorization", "accept-encoding"} <= vary
    assert response.headers["content-type"].startswith("application/json")


# ---- endpoint B: conditional requests ------------------------------------------------------------


def fetch(web, key, **headers):
    return web.get(B, params={"on": TODAY}, headers={**bearer(key), **headers})


def test_the_etag_is_weak_because_the_bytes_differ_between_equal_responses(web, table, scanner_key):
    """generatedAt differs between two full responses and gzip changes the bytes, so the tag
    may only promise that the policy set is equivalent (RFC 9110 section 8.8.1)."""
    table.add("p1")
    with time_machine.travel(NOW, tick=False):
        first = fetch(web, scanner_key)
    with time_machine.travel(NOW + timedelta(minutes=5), tick=False):
        second = fetch(web, scanner_key)

    assert first.headers["etag"].startswith('W/"') and first.headers["etag"].endswith('"')
    assert first.headers["etag"] == second.headers["etag"]
    assert first.content != second.content


def test_a_matching_if_none_match_is_304_with_no_body_and_the_same_headers(web, table, scanner_key):
    table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]

    response = fetch(web, scanner_key, **{"If-None-Match": etag})

    assert response.status_code == 304
    assert response.content == b""
    assert response.headers["etag"] == etag
    assert response.headers["cache-control"] == "private, no-cache"
    assert "authorization" in response.headers["vary"].lower()


@pytest.mark.parametrize(
    "template",
    ["{e}", "{strong}", "W/{strong}", '"nope", {e}', '{e} , "other"', "*"],
    ids=["as sent", "strong form", "weak form", "in a list", "list with spaces", "star"],
)
def test_weak_list_and_star_forms_of_if_none_match_also_give_304(web, table, scanner_key, template):
    table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]

    strong = etag.removeprefix("W/")  # weak comparison: the two forms match each other
    response = fetch(web, scanner_key, **{"If-None-Match": template.format(e=etag, strong=strong)})

    assert response.status_code == 304


@pytest.mark.parametrize("value", ['"0000"', "", "garbage", 'W/"0000"', '"' + "a" * 64 + '"'])
def test_a_stale_or_malformed_if_none_match_gets_the_full_body(web, table, scanner_key, value):
    table.add("p1")

    response = fetch(web, scanner_key, **{"If-None-Match": value})

    assert response.status_code == 200
    assert response.json()["count"] == 1


@pytest.mark.parametrize(
    "value",
    ['"old,*,tag"', '"a,b", "c,*"', 'W/"x,*"', '* , "x"', "*,", '"unterminated', "x,*"],
    ids=[
        "star inside a tag",
        "commas inside tags",
        "weak with star",
        "star in a list",
        "trailing comma",
        "open quote",
        "unquoted",
    ],
)
def test_a_star_or_comma_inside_a_tag_is_not_a_wildcard(web, table, scanner_key, value):
    """`*` matches only as the whole field value, and lists split only outside quoted tags
    (RFC 9110 section 13.1.2). Anything else must get the current policies, not a 304."""
    table.add("p1")

    response = fetch(web, scanner_key, **{"If-None-Match": value})

    assert response.status_code == 200, value


def test_a_star_with_surrounding_spaces_is_still_the_wildcard(web, table, scanner_key):
    table.add("p1")

    assert fetch(web, scanner_key, **{"If-None-Match": "  *  "}).status_code == 304


def test_the_tag_is_found_in_a_list_that_has_commas_inside_other_tags(web, table, scanner_key):
    table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]

    response = fetch(web, scanner_key, **{"If-None-Match": f'"a,b", W/"c,*", {etag}'})

    assert response.status_code == 304


def test_a_changed_policy_set_no_longer_matches_the_old_etag(web, table, scanner_key):
    row = table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]
    row["version"] = 9

    response = fetch(web, scanner_key, **{"If-None-Match": etag})

    assert response.status_code == 200
    assert response.headers["etag"] != etag


def test_304_is_decided_after_auth_never_before(web, table, key_table, scanner_key, read_key):
    table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]
    revoked = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], revoked_at=NOW.isoformat())
    expired = key_table.add(
        [keys.SCOPE_SCANNER_POLICIES_READ], expires_at=(NOW - timedelta(days=1)).isoformat()
    )
    other_workspace = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], workspace=OTHER_WS)
    stale = {"If-None-Match": etag}

    outcomes = {
        "no header": web.get(B, params={"on": TODAY}, headers=stale).status_code,
        "junk": fetch(web, "not-a-key", **stale).status_code,
        "unknown key": fetch(web, keys.generate_key().plaintext, **stale).status_code,
        "revoked": fetch(web, revoked, **stale).status_code,
        "expired": fetch(web, expired, **stale).status_code,
        "wrong scope": fetch(web, read_key, **stale).status_code,
        "wrong workspace": fetch(web, other_workspace, **stale).status_code,
    }

    assert outcomes == {
        "no header": 401,
        "junk": 401,
        "unknown key": 401,
        "revoked": 401,
        "expired": 401,
        "wrong scope": 403,
        "wrong workspace": 403,
    }


# ---- endpoint B: the `enabled` filter -------------------------------------------------------------


def test_enabled_true_returns_only_the_enabled_policies(web, table, scanner_key):
    table.add("p1-open")  # no schedule: enabled
    table.add("p2-starts-today", effective_from=TODAY)  # first day inclusive
    table.add("p3-ends-today", effective_until=TODAY)  # last day inclusive
    table.add("p4-inside", effective_from="2026-12-10", effective_until="2026-12-30")
    table.add("p5-scheduled", effective_from="2026-12-21")  # not started yet
    table.add("p6-expired", effective_until="2026-12-19")  # ended
    table.add("p7-inactive", "inactive")  # inactive status
    table.add("p8-other", workspace=OTHER_WS)  # another workspace

    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))

    assert response.status_code == 200, response.text
    body = response.json()
    assert [p["id"] for p in body["policies"]] == [
        "p1-open",
        "p2-starts-today",
        "p3-ends-today",
        "p4-inside",
    ]
    assert body["count"] == 4
    assert all(p["enabled"] is True for p in body["policies"])
    assert body["contentHash"] == canonical_hash(TODAY, body["policies"])


def test_enabled_true_includes_a_policy_with_no_schedule(web, table, scanner_key):
    table.add("p1")
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert response.status_code == 200
    assert [p["id"] for p in response.json()["policies"]] == ["p1"]


def test_enabled_true_includes_a_policy_whose_window_covers_as_of(web, table, scanner_key):
    table.add("p1", effective_from="2026-12-01", effective_until="2026-12-31")
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert [p["id"] for p in response.json()["policies"]] == ["p1"]


def test_enabled_true_includes_a_policy_starting_exactly_on_as_of(web, table, scanner_key):
    table.add("p1", effective_from=TODAY)
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert [p["id"] for p in response.json()["policies"]] == ["p1"]


def test_enabled_true_includes_a_policy_ending_exactly_on_as_of(web, table, scanner_key):
    table.add("p1", effective_until=TODAY)
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert [p["id"] for p in response.json()["policies"]] == ["p1"]


def test_enabled_true_drops_a_policy_that_has_not_started(web, table, scanner_key):
    table.add("p1", effective_from="2026-12-21")
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert response.json()["policies"] == []


def test_enabled_true_drops_a_policy_that_has_ended(web, table, scanner_key):
    table.add("p1", effective_until="2026-12-19")
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert response.json()["policies"] == []


def test_enabled_true_drops_an_inactive_policy_even_with_an_open_window(web, table, scanner_key):
    table.add("p1", "inactive")
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert response.json()["policies"] == []


def test_enabled_true_respects_the_on_date(web, table, scanner_key):
    table.add("p1", effective_until=TODAY)  # enabled on TODAY, not on tomorrow
    today = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    tomorrow = web.get(
        B, params={"on": "2026-12-21", "enabled": "true"}, headers=bearer(scanner_key)
    )
    assert [p["id"] for p in today.json()["policies"]] == ["p1"]
    assert tomorrow.json()["policies"] == []


def test_enabled_true_with_no_matches_is_200_and_count_zero(web, table, scanner_key):
    table.add("p1", effective_from="2026-12-21")  # not started yet
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert response.status_code == 200
    assert response.json()["count"] == 0
    assert response.json()["policies"] == []


def test_enabled_false_is_refused_with_422(web, table, scanner_key):
    table.add("p1")
    for value in ("false", False):
        response = web.get(B, params={"on": TODAY, "enabled": value}, headers=bearer(scanner_key))
        assert response.status_code == 422, value
        message = response.json()["detail"]
        assert "disabled" in message.lower() or "enabled" in message.lower()


def test_enabled_absent_keeps_the_full_unfiltered_response(web, table, scanner_key):
    table.add("p1-open")
    table.add("p2-inactive", "inactive")
    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))
    body = response.json()
    assert [p["id"] for p in body["policies"]] == ["p1-open", "p2-inactive"]
    assert body["count"] == 2
    assert body["contentHash"] == canonical_hash(TODAY, body["policies"])


def test_enabled_true_still_applies_the_row_limit_to_the_whole_workspace(
    web, table, scanner_key, monkeypatch
):
    monkeypatch.setattr(scanner_service, "MAX_POLICIES", 2)
    for i in range(3):
        table.add(f"p{i}")

    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))

    assert response.status_code == 413


def test_enabled_true_still_applies_the_byte_limit_to_the_whole_workspace(web, table, scanner_key):
    table.too_large = True
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    assert response.status_code == 413


def test_enabled_true_checks_the_exact_unfiltered_size_before_dropping_disabled_rows(
    web, table, scanner_key, monkeypatch
):
    """The repository's byte check counts only names and descriptions (a lower bound); the
    exact limit is enforced on the rendered body. Filtering must not shrink the measured body
    below the limit: an oversized workspace is a 413 even when `enabled=true` would drop rows."""
    table.add("p1", "inactive", description="x" * 400)
    full = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))
    assert full.status_code == 200
    size = len(full.content)
    assert table.too_large is False  # the repository did not refuse it early

    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", size - 1)
    over = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))

    assert over.status_code == 413
    assert "more policies than one response can hold" in over.json()["detail"]
    assert "Use the paginated endpoint." in over.json()["detail"]


def test_enabled_true_with_a_filtered_list_that_fits_is_200_when_the_whole_snapshot_fits(
    web, table, scanner_key, monkeypatch
):
    table.add("p1", "inactive", description="x" * 400)
    size = len(web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).content)

    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", size)
    response = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))

    assert response.status_code == 200
    assert response.json()["count"] == 0
    assert response.json()["policies"] == []


def test_the_unfiltered_etag_never_304s_the_filtered_list_when_they_differ(web, table, scanner_key):
    table.add("p-on")
    table.add("p-off", "inactive")
    unfiltered_etag = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).headers["etag"]

    response = web.get(
        B,
        params={"on": TODAY, "enabled": "true"},
        headers={**bearer(scanner_key), "If-None-Match": unfiltered_etag},
    )

    assert response.status_code == 200
    assert response.json()["count"] == 1


def test_the_filtered_etag_never_304s_the_unfiltered_list_when_they_differ(web, table, scanner_key):
    table.add("p-on")
    table.add("p-off", "inactive")
    filtered_etag = web.get(
        B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key)
    ).headers["etag"]

    response = web.get(
        B,
        params={"on": TODAY},
        headers={**bearer(scanner_key), "If-None-Match": filtered_etag},
    )

    assert response.status_code == 200
    assert response.json()["count"] == 2


def test_a_matching_filtered_etag_gives_304_for_the_same_filtered_list(web, table, scanner_key):
    table.add("p-on")
    table.add("p-off", "inactive")
    etag = web.get(B, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key)).headers[
        "etag"
    ]

    response = web.get(
        B,
        params={"on": TODAY, "enabled": "true"},
        headers={**bearer(scanner_key), "If-None-Match": etag},
    )

    assert response.status_code == 304


def test_a_matching_unfiltered_etag_still_gives_304_for_the_unfiltered_list(
    web, table, scanner_key
):
    table.add("p-on")
    table.add("p-off", "inactive")
    etag = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).headers["etag"]

    response = web.get(
        B,
        params={"on": TODAY},
        headers={**bearer(scanner_key), "If-None-Match": etag},
    )

    assert response.status_code == 304
    assert response.headers["etag"] == etag


# ---- endpoint B: compression ---------------------------------------------------------------------


def test_a_large_response_is_gzipped_and_decodes_to_the_same_body_with_the_same_etag(
    web, table, scanner_key
):
    for i in range(60):
        table.add(f"p{i:03d}", description="Do the right thing. " * 10)
    with time_machine.travel(NOW, tick=False):
        plain = web.get(
            B,
            params={"on": TODAY},
            headers={**bearer(scanner_key), "Accept-Encoding": "identity"},
        )
        zipped = web.get(
            B, params={"on": TODAY}, headers={**bearer(scanner_key), "Accept-Encoding": "gzip"}
        )

    assert plain.status_code == zipped.status_code == 200
    assert "content-encoding" not in plain.headers
    assert zipped.headers["content-encoding"] == "gzip"
    assert zipped.headers["etag"] == plain.headers["etag"]
    # num_bytes_downloaded counts what crossed the wire, before the client decoded it
    assert zipped.num_bytes_downloaded < len(plain.content) / 2
    assert zipped.content == plain.content  # the client library decodes gzip transparently


def test_gzip_is_app_wide_with_a_1024_byte_floor(web):
    middleware = {m.cls.__name__: m.kwargs for m in app.user_middleware}

    assert middleware["GZipMiddleware"]["minimum_size"] == 1024
    names = [m.cls.__name__ for m in app.user_middleware]
    assert names[0] == "CORSMiddleware"  # still outermost, so error responses keep CORS headers


def test_small_responses_are_not_compressed(web):
    response = web.get("/api/v1/health", headers={"Accept-Encoding": "gzip"})

    assert "content-encoding" not in response.headers


# ---- endpoint B: size guards ---------------------------------------------------------------------


def test_over_the_row_limit_is_a_413_and_never_a_truncated_list(
    web, table, scanner_key, monkeypatch
):
    monkeypatch.setattr(scanner_service, "MAX_POLICIES", 3)
    for i in range(4):
        table.add(f"p{i}")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 413
    assert response.json() == {
        "detail": "This workspace has more policies than one response can hold (limit 3). "
        "Use the paginated endpoint."
    }
    assert set(response.json()) == {"detail"}  # an error body, not a partial list


def test_exactly_at_the_row_limit_is_still_served(web, table, scanner_key, monkeypatch):
    monkeypatch.setattr(scanner_service, "MAX_POLICIES", 3)
    for i in range(3):
        table.add(f"p{i}")

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 200 and response.json()["count"] == 3


@pytest.mark.parametrize("condition", ["*", None])
def test_a_snapshot_over_the_byte_limit_is_a_413_with_or_without_if_none_match(
    web, table, scanner_key, monkeypatch, condition
):
    """The size failure must not depend on a request header (RFC 9110 section 13.2)."""
    table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]
    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", 100)
    headers = {"If-None-Match": etag if condition is None else condition}

    response = fetch(web, scanner_key, **headers)

    assert response.status_code == 413


def test_over_the_byte_limit_is_a_413(web, table, scanner_key, monkeypatch):
    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", 2000)
    for i in range(10):
        table.add(f"p{i}", description="x" * 400)

    response = web.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 413
    assert "more policies than one response can hold" in response.json()["detail"]


def test_a_response_exactly_at_the_byte_limit_is_served(web, table, scanner_key, monkeypatch):
    table.add("p1")
    size = len(web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).content)

    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", size)
    assert web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).status_code == 200
    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", size - 1)
    assert web.get(B, params={"on": TODAY}, headers=bearer(scanner_key)).status_code == 413


# ---- endpoint B: who may call it -----------------------------------------------------------------


def test_a_policies_read_key_is_refused_on_the_scanner_endpoint(web, table, read_key):
    table.add("p1")

    response = web.get(B, params={"on": TODAY}, headers=bearer(read_key))

    assert response.status_code == 403
    assert response.json() == {"detail": api_key_auth.WRONG_SCOPE}
    assert table.scanner_calls == []


def test_a_user_session_token_is_refused_on_the_scanner_endpoint_without_any_lookup(
    web, table, key_table
):
    jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"

    response = web.get(B, params={"on": TODAY}, headers=bearer(jwt))

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    assert table.scanner_calls == []


def test_no_authorization_header_is_401(web, table):
    assert web.get(B, params={"on": TODAY}).status_code == 401


def test_a_scanner_key_for_another_workspace_is_403_and_nothing_is_read(web, table, key_table):
    other = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], workspace=OTHER_WS)
    table.add("p1")

    response = web.get(B, params={"on": TODAY}, headers=bearer(other))

    assert response.status_code == 403
    assert response.json() == {"detail": api_key_auth.WRONG_WORKSPACE}
    assert table.scanner_calls == []


def test_a_revoked_or_expired_scanner_key_is_401(web, table, key_table):
    revoked = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], revoked_at=NOW.isoformat())
    expired = key_table.add(
        [keys.SCOPE_SCANNER_POLICIES_READ], expires_at=(NOW - timedelta(seconds=1)).isoformat()
    )

    for key in (revoked, expired):
        response = web.get(B, params={"on": TODAY}, headers=bearer(key))
        assert response.status_code == 401
        assert response.json() == {"detail": api_key_auth.INVALID_KEY}
    assert table.scanner_calls == []


def test_a_key_over_plain_http_from_another_machine_is_refused(table, scanner_key):
    plain = TestClient(app, base_url="http://testserver", client=("203.0.113.9", 5000))

    response = plain.get(B, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 400 and response.json() == {"detail": api_key_auth.NEEDS_TLS}


# ---- rate limit and logging ----------------------------------------------------------------------


@pytest.fixture
def small_limits(monkeypatch):
    monkeypatch.setenv("POLICYDESK_SCANNER_POLICY_REQUESTS_PER_MINUTE", "3")
    monkeypatch.setenv("POLICYDESK_API_KEY_REQUESTS_PER_MINUTE", "2")
    get_settings.cache_clear()


def test_the_defaults_are_120_a_minute_for_the_list_and_30_for_the_scanner():
    settings = get_settings()

    assert settings.api_key_requests_per_minute == 120
    assert settings.scanner_policy_requests_per_minute == 30


def test_the_scanner_endpoint_is_limited_per_key_with_retry_after_and_304s_count(
    web, table, key_table, small_limits
):
    table.add("p1")
    one = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    two = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    with time_machine.travel(NOW, tick=False):
        etag = fetch(web, one).headers["etag"]
        assert fetch(web, one, **{"If-None-Match": etag}).status_code == 304
        assert fetch(web, one).status_code == 200
        limited = fetch(web, one)
        other_key = fetch(web, two)

    assert limited.status_code == 429
    assert 1 <= int(limited.headers["retry-after"]) <= 60
    assert "detail" in limited.json()
    assert other_key.status_code == 200  # the limit is per key


def test_the_window_slides_so_the_key_may_call_again_after_a_minute(
    web, table, scanner_key, small_limits
):
    table.add("p1")
    now = [1000.0]
    limiter = get_api_key_usage_limiter()
    limiter._clock = lambda: now[0]

    for _ in range(3):
        assert fetch(web, scanner_key).status_code == 200
    assert fetch(web, scanner_key).status_code == 429
    now[0] += 61
    assert fetch(web, scanner_key).status_code == 200


def test_requests_that_fail_auth_do_not_use_up_a_keys_quota(web, table, key_table, small_limits):
    table.add("p1")
    read = key_table.add([keys.SCOPE_POLICIES_READ])
    scanner = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    for _ in range(10):
        assert fetch(web, read).status_code == 403

    assert fetch(web, scanner).status_code == 200


def test_a_request_refused_before_any_query_does_not_spend_the_quota(
    web, table, key_table, small_limits
):
    """A 403 for a forbidden status and a 422 for a bad parameter cost nothing (limit: 2)."""
    table.add("p1")
    read = key_table.add([keys.SCOPE_POLICIES_READ])
    for _ in range(5):
        assert web.get(A, params={"status": "draft"}, headers=bearer(read)).status_code == 403
        assert web.get(A, params={"limit": 0}, headers=bearer(read)).status_code == 422

    assert [web.get(A, headers=bearer(read)).status_code for _ in range(3)] == [200, 200, 429]


def test_an_oversized_snapshot_still_spends_the_quota_because_the_work_was_done(
    web, table, key_table, small_limits, monkeypatch
):
    """A 413 comes after reading every row and rendering the body, so it must stay limited."""
    table.add("p1")
    scanner = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    monkeypatch.setattr(scanner_service, "MAX_RESPONSE_BYTES", 10)

    codes = [fetch(web, scanner).status_code for _ in range(5)]

    assert codes == [413, 413, 413, 429, 429]  # the scanner limit is 3 a minute here
    assert len(table.scanner_calls) == 3  # the 429s never reached the database


def test_a_row_limit_413_and_a_server_error_also_stay_counted(
    web, table, key_table, small_limits, monkeypatch
):
    scanner = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    for i in range(3):
        table.add(f"p{i}")
    monkeypatch.setattr(scanner_service, "MAX_POLICIES", 2)
    assert [fetch(web, scanner).status_code for _ in range(4)] == [413, 413, 413, 429]


def test_a_server_error_stays_counted(web, table, key_table, small_limits, monkeypatch):
    read = key_table.add([keys.SCOPE_POLICIES_READ])

    def explode(*_args, **_kwargs):
        raise RuntimeError("database down")

    monkeypatch.setattr(policy_repository, "list_policy_page", explode)
    web = TestClient(app, base_url="https://testserver", raise_server_exceptions=False)

    assert [web.get(A, headers=bearer(read)).status_code for _ in range(3)] == [500, 500, 429]


def test_a_bad_on_date_does_not_spend_the_quota(web, table, scanner_key, small_limits):
    table.add("p1")
    for _ in range(6):
        assert web.get(B, params={"on": "nope"}, headers=bearer(scanner_key)).status_code == 422

    assert [fetch(web, scanner_key).status_code for _ in range(4)] == [200, 200, 200, 429]


def test_enabled_false_does_not_spend_the_quota(web, table, scanner_key, small_limits):
    table.add("p1")
    for _ in range(6):
        bad = web.get(B, params={"on": TODAY, "enabled": "false"}, headers=bearer(scanner_key))
        assert bad.status_code == 422

    assert [fetch(web, scanner_key).status_code for _ in range(4)] == [200, 200, 200, 429]


def test_a_304_and_a_200_both_spend_the_quota(web, table, scanner_key, small_limits):
    table.add("p1")
    etag = fetch(web, scanner_key).headers["etag"]
    assert fetch(web, scanner_key, **{"If-None-Match": etag}).status_code == 304
    assert fetch(web, scanner_key).status_code == 200

    assert fetch(web, scanner_key).status_code == 429


def test_the_two_endpoints_have_separate_counters(web, table, key_table, small_limits):
    table.add("p1")
    scanner = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    for _ in range(3):
        assert fetch(web, scanner).status_code == 200

    assert fetch(web, scanner).status_code == 429
    # the same key is the wrong scope for A, so that is a 403 and not a 429
    assert web.get(A, headers=bearer(scanner)).status_code == 403


def test_a_429_keeps_its_cors_exposure_of_retry_after(web, table, scanner_key, small_limits):
    table.add("p1")
    for _ in range(3):
        fetch(web, scanner_key)

    response = fetch(web, scanner_key, Origin="http://localhost:5173")

    assert response.status_code == 429
    assert "retry-after" in response.headers["access-control-expose-headers"].lower()


def test_each_successful_key_request_logs_the_key_id_and_never_the_key_or_its_hash(
    web, table, key_table, scanner_key, caplog
):
    table.add("p1")
    table.add("p2")
    row = key_table.rows[0]
    etag = None

    with caplog.at_level(logging.INFO, logger="policydesk"):
        ok = fetch(web, scanner_key)
        etag = ok.headers["etag"]
        not_modified = fetch(web, scanner_key, **{"If-None-Match": etag})

    assert not_modified.status_code == 304
    lines = [r.getMessage() for r in caplog.records if "route=scanner_policies" in r.getMessage()]
    assert len(lines) == 2
    assert all(f"key_id={row['id']}" in line and f"workspace_id={WS}" in line for line in lines)
    assert "status=200" in lines[0] and "policy_count=2" in lines[0]
    assert f"response_bytes={len(ok.content)}" in lines[0]
    assert "status=304" in lines[1] and "response_bytes=0" in lines[1]
    assert all("request_id=" in line for line in lines)
    assert scanner_key not in caplog.text
    assert scanner_key.removeprefix("pdk_live_") not in caplog.text
    assert row["key_hash"] not in caplog.text


# ---- the paginated route (A) with a workspace key ------------------------------------------------


def test_a_policies_read_key_lists_active_policies_with_the_admin_client_in_its_own_workspace(
    web, table, read_key
):
    table.add("p-active")
    table.add("p-other", workspace=OTHER_WS)

    response = web.get(A, params={"on": TODAY}, headers=bearer(read_key))

    assert response.status_code == 200, response.text
    body = response.json()
    assert [item["id"] for item in body["items"]] == ["p-active"]
    assert (body["limit"], body["offset"], body["total"]) == (50, 0, 1)
    assert table.page_calls[0]["workspace_id"] == WS
    assert table.page_calls[0]["status"] == "active"
    assert table.page_calls[0]["client"] is table.admin  # type: ignore[attr-defined]


def test_a_key_may_also_read_inactive_policies(web, table, read_key):
    table.add("p-off", "inactive")

    response = web.get(A, params={"status": "inactive"}, headers=bearer(read_key))

    assert response.status_code == 200
    assert [item["id"] for item in response.json()["items"]] == ["p-off"]


@pytest.mark.parametrize("status", ["draft", "pending", "rejected"])
def test_a_key_cannot_ask_for_unreviewed_statuses(web, table, read_key, status):
    table.add("p1", status)

    response = web.get(A, params={"status": status}, headers=bearer(read_key))

    assert response.status_code == 403
    assert response.json() == {"detail": "API keys can read active and inactive policies only."}
    assert table.page_calls == []


def test_a_key_for_the_list_skips_the_avatar_lookup(web, table, read_key):
    table.add("p1")

    response = web.get(A, headers=bearer(read_key))

    assert response.status_code == 200
    assert table.avatar_lookups == []  # type: ignore[attr-defined]
    assert response.json()["items"][0]["createdByAvatarUrl"] is None


def test_a_key_does_not_receive_the_people_behind_a_policy(web, table, read_key):
    """Keys live in CI systems and third-party tools: no user id or name leaves through them.
    The fields stay in the shape (blank or null), so clients written against it keep decoding."""
    table.add(
        "p1",
        owner_id="11111111-aaaa-bbbb-cccc-222222222222",
        created_by="Ada Lovelace",
        submitted_by="33333333-aaaa-bbbb-cccc-444444444444",
        submitted_at="2026-01-03T00:00:00+00:00",
    )

    response = web.get(A, headers=bearer(read_key))

    item = response.json()["items"][0]
    assert (item["ownerId"], item["createdBy"], item["submittedBy"]) == ("", "", None)
    assert item["createdByAvatarUrl"] is None
    assert "Ada" not in response.text and "11111111" not in response.text
    assert "33333333" not in response.text
    # what a key is for is still there
    assert (item["id"], item["name"], item["version"], item["status"]) == (
        "p1",
        "Policy p1",
        3,
        "active",
    )
    assert item["updatedAt"] and item["labels"] == ["security"]


def test_a_signed_in_member_still_sees_who_owns_a_policy(web, table, signed_in):
    table.add("p1", owner_id="user-1", created_by="Ada", submitted_by="user-2")

    item = web.get(A, headers=bearer("session-token")).json()["items"][0]

    assert (item["ownerId"], item["createdBy"], item["submittedBy"]) == ("user-1", "Ada", "user-2")


def test_a_key_for_another_workspace_cannot_use_the_list_route(web, table, key_table):
    other = key_table.add([keys.SCOPE_POLICIES_READ], workspace=OTHER_WS)
    table.add("p1")

    response = web.get(A, headers=bearer(other))

    assert response.status_code == 403
    assert table.page_calls == []


def test_a_scanner_key_is_refused_on_the_list_route(web, table, scanner_key):
    response = web.get(A, headers=bearer(scanner_key))

    assert response.status_code == 403 and response.json() == {"detail": api_key_auth.WRONG_SCOPE}
    assert table.page_calls == []


def test_the_list_route_is_limited_per_key(web, table, read_key, small_limits):
    table.add("p1")

    codes = [web.get(A, headers=bearer(read_key)).status_code for _ in range(3)]
    limited = web.get(A, headers=bearer(read_key))

    assert codes == [200, 200, 429]
    assert limited.headers["retry-after"].isdigit()


def test_a_key_request_on_the_list_route_is_logged_with_the_key_id(
    web, table, key_table, read_key, caplog
):
    table.add("p1")
    with caplog.at_level(logging.INFO, logger="policydesk"):
        web.get(A, headers=bearer(read_key))

    lines = [r.getMessage() for r in caplog.records if "route=policies" in r.getMessage()]
    assert len(lines) == 1
    assert f"key_id={key_table.rows[0]['id']}" in lines[0] and "policy_count=1" in lines[0]
    assert read_key not in caplog.text


def test_a_revoked_key_is_401_on_the_list_route(web, table, key_table):
    revoked = key_table.add([keys.SCOPE_POLICIES_READ], revoked_at=NOW.isoformat())

    assert web.get(A, headers=bearer(revoked)).status_code == 401


# ---- the paginated route (A) with a user session: unchanged --------------------------------------


@pytest.fixture
def signed_in(monkeypatch):
    user = SimpleNamespace(id="user-1", name="Ada", supabase=object())
    monkeypatch.setattr(external_routes, "get_current_user", lambda request, authorization: user)
    checked = []
    monkeypatch.setattr(
        external_routes, "require_reviewer_or_above", lambda *args: checked.append(args)
    )
    return SimpleNamespace(user=user, checked=checked)


def test_a_signed_in_member_still_lists_with_their_own_client_and_any_status(web, table, signed_in):
    table.add("p-draft", "draft")

    response = web.get(A, params={"status": "draft"}, headers=bearer("session-token"))

    assert response.status_code == 200
    assert [item["id"] for item in response.json()["items"]] == ["p-draft"]
    assert table.page_calls[0]["client"] is signed_in.user.supabase
    assert signed_in.checked == [(signed_in.user.supabase, WS, "user-1")]
    assert table.avatar_lookups == [1]  # type: ignore[attr-defined]


def test_a_member_who_is_refused_gets_the_same_403_as_before(web, table, monkeypatch, signed_in):
    def deny(*_args):
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )

    monkeypatch.setattr(external_routes, "require_reviewer_or_above", deny)

    response = web.get(A, headers=bearer("session-token"))

    assert response.status_code == 403
    assert response.json() == {"detail": "You are not an active member of this workspace."}


def test_a_session_token_is_never_treated_as_a_key(web, table, signed_in):
    web.get(A, headers=bearer("session-token"))

    assert table.page_calls[0]["client"] is signed_in.user.supabase


def test_a_bad_session_token_is_401_from_the_session_check(web, table, monkeypatch):
    def refuse(request, authorization):
        raise HTTPException(status_code=401, detail="Your session is invalid or expired.")

    monkeypatch.setattr(external_routes, "get_current_user", refuse)

    assert web.get(A, headers=bearer("junk")).status_code == 401


# ---- the short scanner address: /api/v1/scanner/policies ----------------------------------------


S = "/api/v1/scanner/policies"


def fetch_short(web, key, **headers):
    return web.get(S, params={"on": TODAY}, headers={**bearer(key), **headers})


def test_the_short_address_reads_the_keys_own_workspace_and_only_it(web, table, key_table):
    table.add("a-policy", workspace=WS)
    table.add("b-policy", workspace=OTHER_WS)
    key_a = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    key_b = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], workspace=OTHER_WS)

    a_body = web.get(S, params={"on": TODAY}, headers=bearer(key_a)).json()
    b_body = web.get(S, params={"on": TODAY}, headers=bearer(key_b)).json()

    assert [p["id"] for p in a_body["policies"]] == ["a-policy"]
    assert a_body["workspaceId"] == WS
    assert [p["id"] for p in b_body["policies"]] == ["b-policy"]
    assert b_body["workspaceId"] == OTHER_WS


@pytest.mark.parametrize("where", ["query", "header"])
def test_a_caller_supplied_workspace_id_never_changes_which_workspace_is_read(
    web, table, key_table, where
):
    table.add("a-policy", workspace=WS)
    table.add("b-policy", workspace=OTHER_WS)
    key_a = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    headers = {**bearer(key_a), **({"workspace_id": OTHER_WS} if where == "header" else {})}
    params = {"on": TODAY, **({"workspace_id": OTHER_WS} if where == "query" else {})}

    response = web.get(S, params=params, headers=headers)

    assert response.status_code == 200
    assert [p["id"] for p in response.json()["policies"]] == ["a-policy"]
    assert response.json()["workspaceId"] == WS
    assert table.scanner_calls == [(WS, scanner_service.MAX_POLICIES)]


def test_a_key_on_another_workspaces_long_address_is_still_403(web, table, key_table):
    key_b = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], workspace=OTHER_WS)
    table.add("a-policy", workspace=WS)

    response = web.get(B, params={"on": TODAY}, headers=bearer(key_b))

    assert response.status_code == 403
    assert response.json() == {"detail": api_key_auth.WRONG_WORKSPACE}
    assert table.scanner_calls == []


def test_the_short_address_and_the_long_address_agree_on_body_and_etag(web, table, scanner_key):
    table.add("p1")
    table.add("p2", status="inactive")
    with time_machine.travel(NOW, tick=False):
        long = fetch(web, scanner_key)
        short = fetch_short(web, scanner_key)

    assert (short.status_code, long.status_code) == (200, 200)
    assert short.headers["etag"] == long.headers["etag"]
    assert short.json() == long.json()
    assert short.json()["generatedAt"] == long.json()["generatedAt"] == "2026-12-20T12:00:00Z"
    assert short.headers["cache-control"] == long.headers["cache-control"]
    assert short.headers["vary"] == long.headers["vary"]


def test_the_short_address_returns_the_same_policies_including_severity_and_enabled_filter(
    web, table, scanner_key
):
    table.add("p-low", severity="low")
    table.add("p-default")  # no stored severity: the database default is medium
    table.add("p-high", severity="high", effective_from="2026-12-21")
    table.add("p-inactive", status="inactive", severity="high")

    with time_machine.travel(NOW, tick=False):
        answers = {}
        for params in ({"on": TODAY}, {"on": TODAY, "enabled": "true"}):
            long = web.get(B, params=params, headers=bearer(scanner_key))
            short = web.get(S, params=params, headers=bearer(scanner_key))
            assert short.status_code == long.status_code == 200
            assert short.headers["etag"] == long.headers["etag"]
            assert short.json() == long.json()
            answers[params.get("enabled", "all")] = short.json()

    all_policies = answers["all"]["policies"]
    assert all("severity" in p for p in all_policies)
    assert {p["id"]: p["severity"] for p in all_policies} == {
        "p-default": "medium",
        "p-high": "high",
        "p-inactive": "high",
        "p-low": "low",
    }
    assert [p["id"] for p in answers["true"]["policies"]] == ["p-default", "p-low"]
    assert [p["severity"] for p in answers["true"]["policies"]] == ["medium", "low"]


def test_an_etag_from_one_address_is_a_304_on_the_other(web, table, scanner_key):
    table.add("p1")
    with time_machine.travel(NOW, tick=False):
        from_long = fetch(web, scanner_key).headers["etag"]
        from_short = fetch_short(web, scanner_key).headers["etag"]

        from_short_to_long = fetch(web, scanner_key, **{"If-None-Match": from_short})
        from_long_to_short = fetch_short(web, scanner_key, **{"If-None-Match": from_long})

    assert from_short_to_long.status_code == 304 and from_short_to_long.content == b""
    assert from_long_to_short.status_code == 304 and from_long_to_short.content == b""


def test_the_short_address_refuses_the_same_bad_credentials_as_the_long_address(
    web, table, key_table
):
    table.add("p1")
    revoked = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ], revoked_at=NOW.isoformat())
    expired = key_table.add(
        [keys.SCOPE_SCANNER_POLICIES_READ], expires_at=(NOW - timedelta(seconds=1)).isoformat()
    )
    read = key_table.add([keys.SCOPE_POLICIES_READ])
    jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"
    cases = {
        "missing": None,
        "malformed": "not-a-key",
        "unknown": keys.generate_key().plaintext,
        "revoked": revoked,
        "expired": expired,
        "wrong_scope": read,
        "login_token": jwt,
    }

    for name, key in cases.items():
        hdrs = bearer(key) if key else {}
        long = web.get(B, params={"on": TODAY}, headers=hdrs)
        short = web.get(S, params={"on": TODAY}, headers=hdrs)
        assert short.status_code == long.status_code, name
        assert short.json() == long.json(), name
        assert short.headers.get("www-authenticate") == long.headers.get("www-authenticate"), name
    # Nothing was read for any refused credential.
    assert table.scanner_calls == []


def test_the_short_address_shares_the_per_key_quota_with_the_long_address(
    web, table, key_table, small_limits
):
    table.add("p1")
    key = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
    with time_machine.travel(NOW, tick=False):
        assert fetch(web, key).status_code == 200
        assert fetch_short(web, key).status_code == 200
        assert fetch(web, key).status_code == 200
        limited_long = fetch(web, key)
        limited_short = fetch_short(web, key)
        other_key = key_table.add([keys.SCOPE_SCANNER_POLICIES_READ])
        fresh = fetch_short(web, other_key)

    assert limited_long.status_code == 429 and limited_short.status_code == 429
    assert limited_long.json() == limited_short.json()
    assert 1 <= int(limited_long.headers["retry-after"]) <= 60
    assert fresh.status_code == 200


def test_the_short_address_supports_enabled_true_false_and_on(web, table, scanner_key):
    table.add("enabled", effective_from=None)
    table.add("scheduled", effective_from="2026-12-21")
    table.add("inactive", status="inactive")

    all_response = web.get(S, params={"on": TODAY}, headers=bearer(scanner_key))
    only_enabled = web.get(S, params={"on": TODAY, "enabled": "true"}, headers=bearer(scanner_key))
    refused = web.get(S, params={"on": TODAY, "enabled": "false"}, headers=bearer(scanner_key))
    bad_date = web.get(S, params={"on": "not-a-date"}, headers=bearer(scanner_key))

    assert {p["id"] for p in all_response.json()["policies"]} == {
        "enabled",
        "scheduled",
        "inactive",
    }
    assert [p["id"] for p in only_enabled.json()["policies"]] == ["enabled"]
    assert refused.status_code == 422
    assert bad_date.status_code == 422
    # The long address gives the same answers.
    assert (
        web.get(B, params={"on": TODAY, "enabled": "false"}, headers=bearer(scanner_key)).json()
        == refused.json()
    )


def test_the_short_address_refuses_a_key_over_plain_http_from_another_machine(table, scanner_key):
    plain = TestClient(app, base_url="http://testserver", client=("203.0.113.9", 5000))

    response = plain.get(S, params={"on": TODAY}, headers=bearer(scanner_key))

    assert response.status_code == 400 and response.json() == {"detail": api_key_auth.NEEDS_TLS}


# ---- OpenAPI -------------------------------------------------------------------------------------


def test_openapi_documents_the_scanner_endpoint():
    schema = app.openapi()
    operation = schema["paths"]["/api/v1/workspaces/{workspace_id}/scanner/policies"]["get"]

    assert operation["tags"] == ["scanner"]
    assert operation["summary"]
    for text in ("scanner:policies:read", "If-None-Match", "5,000", "1.5 MiB"):
        assert text in operation["description"]
    for code in ("200", "304", "400", "401", "403", "413", "422", "429"):
        assert code in operation["responses"], code
    invalid = operation["responses"]["422"]["content"]["application/json"]["schema"]["$ref"]
    assert invalid.endswith("/HTTPValidationError")  # FastAPI's own array-shaped detail
    for code in ("400", "401", "403", "413", "429"):
        ref = operation["responses"][code]["content"]["application/json"]["schema"]["$ref"]
        assert ref.endswith("/ErrorResponse")
    ok = operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert ok.endswith("/ScannerPoliciesResponse")
    assert "ETag" in operation["responses"]["200"]["headers"]
    assert "Retry-After" in operation["responses"]["429"]["headers"]
    names = {p["name"] for p in operation["parameters"]}
    assert "on" in names and "enabled" in names
    assert "limit" not in names and "offset" not in names
    assert (
        "enabled=true" in operation["description"] and "enabled=false" in operation["description"]
    )
    assert operation["security"] == [{"WorkspaceApiKey": []}]

    schemas = schema["components"]["schemas"]
    assert set(schemas["ScannerPoliciesResponse"]["properties"]) == {
        "workspaceId",
        "asOf",
        "generatedAt",
        "count",
        "contentHash",
        "policies",
    }
    for name in ("ScannerPoliciesResponse", "ScannerPolicy"):
        for prop, definition in schemas[name]["properties"].items():
            assert definition.get("description"), f"{name}.{prop} needs a description"


def test_openapi_documents_the_short_scanner_address_with_the_same_contract():
    schema = app.openapi()
    long = schema["paths"]["/api/v1/workspaces/{workspace_id}/scanner/policies"]["get"]
    short = schema["paths"]["/api/v1/scanner/policies"]["get"]

    assert short["tags"] == ["scanner"]
    assert short["summary"]
    for text in ("scanner:policies:read", "If-None-Match", "5,000", "1.5 MiB", "severity"):
        assert text in short["description"]
    assert "enabled=true" in short["description"] and "enabled=false" in short["description"]
    assert "workspace" in short["description"].lower()
    assert "severity" in schema["components"]["schemas"]["ScannerPolicy"]["properties"]
    assert set(short["responses"]) == set(long["responses"])
    assert short["security"] == [{"WorkspaceApiKey": []}]
    names = {p["name"] for p in short["parameters"]}
    assert "on" in names and "enabled" in names
    assert "workspace_id" not in names
    for param in short["parameters"]:
        assert param["in"] != "path", param
    # The long address is still documented too.
    assert "on" in {p["name"] for p in long["parameters"]}
    assert {p["name"]: p["in"] for p in long["parameters"] if p["name"] == "workspace_id"} == {
        "workspace_id": "path"
    }


def test_openapi_declares_the_api_key_scheme_and_both_credentials_on_the_list_route():
    schema = app.openapi()
    schemes = schema["components"]["securitySchemes"]
    operation = schema["paths"]["/api/v1/workspaces/{workspace_id}/policies"]["get"]

    assert schemes["WorkspaceApiKey"]["type"] == "http"
    assert schemes["WorkspaceApiKey"]["scheme"] == "bearer"
    assert "pdk_live_" in schemes["WorkspaceApiKey"]["bearerFormat"]
    assert {"WorkspaceApiKey": []} in operation["security"]
    assert any(name != "WorkspaceApiKey" for entry in operation["security"] for name in entry)
    assert "api keys coming" not in operation["description"].lower()
    assert "policies:read" in operation["description"]
    for code in ("400", "401", "403", "422", "429"):
        assert code in operation["responses"], code
    invalid = operation["responses"]["422"]["content"]["application/json"]["schema"]["$ref"]
    assert invalid.endswith("/HTTPValidationError"), (
        "detail is an array, not ErrorResponse's string"
    )


def test_the_scanner_policy_route_is_registered_once_under_the_workspace_prefix():
    paths = [p for p in app.openapi()["paths"] if p.endswith("/scanner/policies")]

    assert set(paths) == {
        "/api/v1/workspaces/{workspace_id}/scanner/policies",
        "/api/v1/scanner/policies",
    }
    assert scanner_routes.long_router.prefix == "/workspaces/{workspace_id}/scanner/policies"
    assert scanner_routes.short_router.prefix == "/scanner/policies"
