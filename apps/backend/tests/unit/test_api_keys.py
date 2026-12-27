"""Workspace API keys: key format, hashing, management rules and the external-route auth.

The database is replaced by an in-memory store that behaves like the `api_keys` table; the role
checks run for real against fake memberships.
"""

import base64
import hashlib
import json
import logging
import socket
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Annotated
from unittest.mock import MagicMock

import pytest
import time_machine
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api import api_key_auth
from policydesk_api.api.api_key_auth import ApiKeyPrincipal, require_api_key
from policydesk_api.core import api_keys as keys
from policydesk_api.core import permissions
from policydesk_api.repositories import api_keys as repository
from policydesk_api.services import api_keys as service

WS = str(uuid.uuid4())
OTHER_WS = str(uuid.uuid4())
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _no_network_attempts_hide_behind_401s(monkeypatch):
    """get_current_user turns any error from the auth call, a refused socket included, into a 401.
    Fail the test if anything here tried to open a connection, so a 401 always means the code
    refused the credential."""
    attempts: list[object] = []

    def record(self, *args):
        attempts.append(args)
        raise OSError("blocked")

    monkeypatch.setattr(socket.socket, "connect", record)
    yield
    assert attempts == [], f"unexpected network use: {attempts}"


# ---- fakes -------------------------------------------------------------------------------------


class FakeTable:
    """What the repository functions need from the `api_keys` table."""

    def __init__(self) -> None:
        self.rows: list[dict] = []
        self.touches = 0

    def insert_key(self, client, row: dict) -> dict:
        # The database trigger `api_keys_limit` refuses the 26th active key atomically.
        active = sum(
            1
            for r in self.rows
            if r["workspace_id"] == row["workspace_id"]
            and r["revoked_at"] is None
            and r["expires_at"] > datetime.now(UTC).isoformat()
        )
        if active >= 25:
            raise APIError({"code": "PT409", "message": "A workspace can hold 25 active API keys."})
        stored = {
            "id": str(uuid.uuid4()),
            "created_at": datetime.now(UTC).isoformat(),
            "last_used_at": None,
            "revoked_at": None,
            **row,
        }
        if stored.get("expires_at") is None:
            raise APIError({"code": "23502", "message": "null value in column expires_at"})
        self.rows.append(stored)
        return dict(stored)

    def list_keys(self, client, workspace_id: str, limit: int, offset: int) -> list[dict]:
        rows = [dict(r) for r in self.rows if r["workspace_id"] == workspace_id]
        return rows[offset : offset + limit]

    def get_by_hash(self, client, key_hash: str) -> dict | None:
        found = [r for r in self.rows if r["key_hash"] == key_hash]
        return dict(found[0]) if found else None

    def get_in_workspace(self, client, workspace_id: str, key_id: str) -> dict | None:
        found = [r for r in self.rows if r["id"] == key_id and r["workspace_id"] == workspace_id]
        return dict(found[0]) if found else None

    def revoke(self, client, workspace_id: str, key_id: str, now_iso: str) -> dict | None:
        for row in self.rows:
            if row["id"] == key_id and row["workspace_id"] == workspace_id:
                row["revoked_at"] = row["revoked_at"] or now_iso
                return dict(row)
        return None

    def touch_last_used(self, client, key_id: str) -> None:
        """What the `touch_api_key` function does: set it only when it is empty or 5 minutes old."""
        self.touches += 1
        now = datetime.now(UTC)
        for row in self.rows:
            if row["id"] == key_id and (
                row["last_used_at"] is None
                or datetime.fromisoformat(row["last_used_at"]) <= now - timedelta(minutes=5)
            ):
                row["last_used_at"] = now.isoformat()


@pytest.fixture
def table(monkeypatch) -> FakeTable:
    fake = FakeTable()
    for name in (
        "insert_key",
        "list_keys",
        "get_by_hash",
        "get_in_workspace",
        "revoke",
        "touch_last_used",
    ):
        monkeypatch.setattr(repository, name, getattr(fake, name))
    monkeypatch.setattr(service, "get_admin_client", MagicMock())
    return fake


@pytest.fixture
def roles(monkeypatch) -> dict:
    """(workspace, user) -> role; a missing entry is a stranger."""
    memberships: dict[tuple[str, str], str] = {}

    def get_membership_row(client, workspace_id, user_id):
        role = memberships.get((workspace_id, user_id))
        return {"role": role, "status": "active"} if role else None

    monkeypatch.setattr(permissions, "get_membership_row", get_membership_row)
    memberships[(WS, "owner")] = "owner"
    memberships[(WS, "admin")] = "security_admin"
    memberships[(WS, "reviewer")] = "reviewer"
    memberships[(OTHER_WS, "outsider")] = "owner"
    return memberships


def user(user_id: str) -> SimpleNamespace:
    return SimpleNamespace(id=user_id, name=user_id.title(), supabase=MagicMock())


def create(table, roles, who="owner", **overrides) -> dict:
    values = {"name": "CI scanner", "scopes": None, "expires_in_days": 90, **overrides}
    return service.create_key(
        user(who), WS, values["name"], values["scopes"], values["expires_in_days"]
    )


# ---- key format and hashing ----------------------------------------------------------------------


def test_a_key_has_a_recognisable_prefix_and_at_least_32_bytes_of_entropy():
    generated = keys.generate_key()

    assert generated.plaintext.startswith("pdk_live_")
    secret = generated.plaintext.removeprefix("pdk_live_")
    raw = base64.urlsafe_b64decode(secret + "=" * (-len(secret) % 4))
    assert len(raw) >= 32
    assert keys.looks_like_key(generated.plaintext)


def test_every_generated_key_is_different():
    assert len({keys.generate_key().plaintext for _ in range(200)}) == 200


def test_only_a_sha256_of_the_key_is_kept_and_the_display_prefix_is_short():
    generated = keys.generate_key()

    assert generated.key_hash == hashlib.sha256(generated.plaintext.encode()).hexdigest()
    assert generated.plaintext.startswith(generated.prefix)
    assert generated.prefix.startswith("pdk_live_")
    assert len(generated.prefix) <= len("pdk_live_") + 6
    assert generated.plaintext not in (generated.key_hash, generated.prefix)


@pytest.mark.parametrize(
    "value",
    [
        "",
        "pdk_live_",
        "pdk_live_short",
        "eyJhbGciOi.jwt.token",
        "pdk_test_" + "A" * 43,
        "pdk_live_" + "A" * 42,
        "pdk_live_" + "A" * 44,
        "pdk_live_" + "A" * 42 + "!",
        " pdk_live_" + "A" * 43,
    ],
)
def test_strings_that_are_not_keys_are_recognised_without_a_lookup(value):
    assert not keys.looks_like_key(value)


# ---- creating, listing, revoking -----------------------------------------------------------------


def test_creating_a_key_shows_it_once_and_stores_only_its_hash(table, roles):
    created = create(table, roles)

    plaintext = created["key"]
    assert keys.looks_like_key(plaintext)
    assert created["prefix"] == plaintext[: len(created["prefix"])]
    stored = table.rows[0]
    assert stored["key_hash"] == keys.hash_key(plaintext)
    assert plaintext not in json.dumps(table.rows)
    assert (stored["workspace_id"], stored["created_by"], stored["scopes"]) == (
        WS,
        "owner",
        ["policies:read"],
    )


def test_the_listing_never_contains_the_key_or_its_hash(table, roles):
    created = create(table, roles)

    listed = service.list_keys(user("admin"), WS)

    assert [item["id"] for item in listed] == [created["id"]]
    blob = json.dumps(listed)
    assert created["key"] not in blob
    assert table.rows[0]["key_hash"] not in blob
    assert "key" not in listed[0] and "keyHash" not in listed[0] and "key_hash" not in listed[0]
    assert listed[0]["prefix"] == created["prefix"]


def test_the_plaintext_key_is_never_logged(table, roles, caplog):
    with caplog.at_level(logging.DEBUG):
        created = create(table, roles)
        service.revoke_key(user("owner"), WS, created["id"])

    assert created["key"] not in caplog.text
    assert created["key"].removeprefix("pdk_live_") not in caplog.text


@pytest.mark.parametrize("who", ["owner", "admin"])
def test_owners_and_security_admins_manage_keys(table, roles, who):
    created = create(table, roles, who)
    assert [item["id"] for item in service.list_keys(user(who), WS)] == [created["id"]]
    assert service.revoke_key(user(who), WS, created["id"])["revokedAt"]


@pytest.mark.parametrize("who", ["reviewer", "outsider", "nobody"])
def test_reviewers_and_strangers_cannot_manage_keys(table, roles, who):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, who)
    assert refused.value.status_code == 403
    with pytest.raises(HTTPException) as listing:
        service.list_keys(user(who), WS)
    assert listing.value.status_code == 403
    assert table.rows == []


def test_a_reviewer_cannot_revoke(table, roles):
    created = create(table, roles)
    with pytest.raises(HTTPException) as refused:
        service.revoke_key(user("reviewer"), WS, created["id"])
    assert refused.value.status_code == 403
    assert table.rows[0]["revoked_at"] is None


def test_a_key_of_another_workspace_cannot_be_revoked_through_this_one(table, roles):
    roles[(OTHER_WS, "owner")] = "owner"
    foreign = service.create_key(user("outsider"), OTHER_WS, "theirs", None, 90)

    with pytest.raises(HTTPException) as missing:
        service.revoke_key(user("owner"), WS, foreign["id"])

    assert missing.value.status_code == 404
    assert table.rows[0]["revoked_at"] is None


def test_revoking_twice_is_fine_and_keeps_the_first_time(table, roles):
    created = create(table, roles)
    with time_machine.travel(NOW, tick=False):
        first = service.revoke_key(user("owner"), WS, created["id"])
    with time_machine.travel(NOW + timedelta(hours=1), tick=False):
        second = service.revoke_key(user("owner"), WS, created["id"])
    assert first["revokedAt"] == second["revokedAt"]


@pytest.mark.parametrize("name", ["", "   ", "x" * 81])
def test_names_must_be_between_1_and_80_characters(table, roles, name):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, name=name)
    assert refused.value.status_code == 422


def test_the_name_is_trimmed(table, roles):
    assert create(table, roles, name="  CI  ")["name"] == "CI"


def test_unknown_scopes_are_refused(table, roles):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, scopes=["policies:write"])
    assert refused.value.status_code == 422
    with pytest.raises(HTTPException):
        create(table, roles, scopes=[])


@pytest.mark.parametrize("days", [None, 0, -1, 731, 100000])
def test_expiry_is_required_and_must_be_between_1_and_730_days(table, roles, days):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, expires_in_days=days)
    assert refused.value.status_code == 422


@pytest.mark.parametrize("days", [1, 90, 730])
def test_the_edges_of_the_expiry_range_are_accepted(table, roles, days):
    with time_machine.travel(NOW, tick=False):
        created = create(table, roles, expires_in_days=days)
    assert created["expiresAt"] == (NOW + timedelta(days=days)).isoformat()


def test_every_listed_key_has_an_expiry(table, roles):
    create(table, roles)
    create(table, roles, expires_in_days=730)
    assert all(item["expiresAt"] for item in service.list_keys(user("owner"), WS))


def test_a_key_can_expire(table, roles):
    with time_machine.travel(NOW, tick=False):
        created = create(table, roles, expires_in_days=30)
    assert created["expiresAt"] == (NOW + timedelta(days=30)).isoformat()


def test_the_databases_cap_of_25_active_keys_becomes_a_409(table, roles):
    for _ in range(service.MAX_ACTIVE_KEYS):
        create(table, roles)
    with pytest.raises(HTTPException) as refused:
        create(table, roles)
    assert refused.value.status_code == 409
    # Revoking one frees a slot.
    service.revoke_key(user("owner"), WS, table.rows[0]["id"])
    create(table, roles)


def test_other_database_errors_are_not_mistaken_for_the_cap(table, roles, monkeypatch):
    def broken(client, row):
        raise APIError({"code": "23514", "message": "check violated"})

    monkeypatch.setattr(repository, "insert_key", broken)
    with pytest.raises(APIError):
        create(table, roles)


# ---- the external-route auth dependency ------------------------------------------------------------


@pytest.fixture
def external(table, roles, monkeypatch):
    """A tiny app with one route guarded like the external policies endpoint will be."""
    monkeypatch.setattr(api_key_auth, "get_admin_client", MagicMock())
    app = FastAPI()

    @app.get("/ext/workspaces/{workspace_id}/policies")
    def read(
        principal: Annotated[ApiKeyPrincipal, Depends(require_api_key("policies:read"))],
    ) -> dict:
        return {"workspace": principal.workspace_id, "key": principal.key_id}

    @app.get("/ext/workspaces/{workspace_id}/admin")
    def admin(
        principal: Annotated[ApiKeyPrincipal, Depends(require_api_key("policies:write"))],
    ) -> dict:
        return {}

    return SimpleNamespace(
        client=TestClient(app, base_url="https://testserver"), table=table, app=app
    )


def get(external, key: str | None, workspace: str = WS, path: str = "policies"):
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    return external.client.get(f"/ext/workspaces/{workspace}/{path}", headers=headers)


def test_a_valid_key_reads_its_own_workspace(external, roles):
    key = create(external.table, roles)["key"]

    response = get(external, key)

    assert response.status_code == 200
    assert response.json()["workspace"] == WS


def test_a_missing_header_is_401_with_a_bearer_challenge(external):
    response = get(external, None)
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"


@pytest.mark.parametrize("scheme", ["Basic", "Token", "bearer-ish"])
def test_other_schemes_are_401(external, roles, scheme):
    key = create(external.table, roles)["key"]
    response = external.client.get(
        f"/ext/workspaces/{WS}/policies", headers={"Authorization": f"{scheme} {key}"}
    )
    assert response.status_code == 401


def test_the_scheme_name_is_case_insensitive(external, roles):
    key = create(external.table, roles)["key"]
    response = external.client.get(
        f"/ext/workspaces/{WS}/policies", headers={"Authorization": f"bearer {key}"}
    )
    assert response.status_code == 200


def session_token(user_id: str = "owner") -> str:
    """A signed, JWT-shaped session token like the ones Supabase issues."""
    import jwt

    return jwt.encode({"sub": user_id, "role": "authenticated"}, "x" * 32, algorithm="HS256")


def test_a_user_session_token_is_not_an_api_key(external, roles):
    key = create(external.table, roles)["key"]
    assert get(external, key).status_code == 200  # control: the same route accepts a key
    assert get(external, session_token()).status_code == 401


def test_an_unknown_key_is_401(external):
    assert get(external, keys.generate_key().plaintext).status_code == 401


def test_a_revoked_key_stops_working_at_once(external, roles):
    created = create(external.table, roles)
    assert get(external, created["key"]).status_code == 200

    service.revoke_key(user("owner"), WS, created["id"])

    response = get(external, created["key"])
    assert response.status_code == 401
    assert response.json() == get(external, keys.generate_key().plaintext).json()


def test_an_expired_key_is_401(external, roles):
    with time_machine.travel(NOW, tick=False):
        key = create(external.table, roles, expires_in_days=1)["key"]
        assert get(external, key).status_code == 200
    with time_machine.travel(NOW + timedelta(days=1, seconds=1), tick=False):
        assert get(external, key).status_code == 401


def test_a_key_row_without_an_expiry_is_refused_not_trusted(external, roles):
    """The database forbids it; if such a row ever existed it must not mean "never expires"."""
    key = create(external.table, roles)["key"]
    external.table.rows[0]["expires_at"] = None
    assert get(external, key).status_code == 401


def test_a_key_without_the_needed_scope_is_403(external, roles):
    key = create(external.table, roles)["key"]
    response = get(external, key, path="admin")
    assert response.status_code == 403


def test_a_key_cannot_read_another_workspace(external, roles):
    key = create(external.table, roles)["key"]

    response = get(external, key, workspace=OTHER_WS)

    assert response.status_code == 403
    assert OTHER_WS not in json.dumps(response.json())


def test_the_workspace_comparison_ignores_letter_case(external, roles):
    key = create(external.table, roles)["key"]
    assert get(external, key, workspace=WS.upper()).status_code == 200


def test_the_hash_is_compared_in_constant_time(external, roles, monkeypatch):
    key = create(external.table, roles)["key"]
    compared = []
    real = api_key_auth.hmac.compare_digest
    monkeypatch.setattr(
        api_key_auth.hmac, "compare_digest", lambda a, b: compared.append((a, b)) or real(a, b)
    )

    assert get(external, key).status_code == 200
    assert compared == [(keys.hash_key(key), keys.hash_key(key))]


def test_last_used_is_recorded_but_not_on_every_request(external, roles):
    key = create(external.table, roles)["key"]
    with time_machine.travel(NOW, tick=False):
        get(external, key)
        get(external, key)
        get(external, key)
    assert external.table.touches == 1
    assert external.table.rows[0]["last_used_at"] == NOW.isoformat()

    with time_machine.travel(NOW + timedelta(minutes=10), tick=False):
        get(external, key)
    assert external.table.touches == 2


def test_a_failure_to_record_last_used_does_not_fail_the_request(external, roles, monkeypatch):
    key = create(external.table, roles)["key"]

    def broken(*args, **kwargs):
        raise RuntimeError("database down")

    monkeypatch.setattr(repository, "touch_last_used", broken)
    assert get(external, key).status_code == 200


def test_the_same_bad_key_from_one_address_is_slowed_down(external, roles, settings_env):
    settings_env(api_key_failures_per_key="3")
    revoked = keys.generate_key().plaintext
    for _ in range(3):
        assert get(external, revoked).status_code == 401

    blocked = get(external, revoked)

    assert blocked.status_code == 429
    assert int(blocked.headers["retry-after"]) >= 1


def test_guessing_different_keys_is_not_blocked_by_the_limit_but_each_guess_fails(
    external, roles, settings_env
):
    settings_env(api_key_failures_per_key="2")
    for _ in range(10):
        assert get(external, keys.generate_key().plaintext).status_code == 401


def test_a_valid_key_is_never_blocked_by_other_keys_failing_from_its_address(
    external, roles, settings_env
):
    settings_env(api_key_failures_per_key="2")
    old = create(external.table, roles)
    service.revoke_key(user("owner"), WS, old["id"])
    # A revoked key still polling after rotation, from the same address as the new one.
    for _ in range(5):
        get(external, old["key"])
    assert get(external, old["key"]).status_code == 429

    new_key = create(external.table, roles)["key"]

    for _ in range(10):
        assert get(external, new_key).status_code == 200


def test_a_good_key_is_not_counted_against_the_limit(external, roles, settings_env):
    settings_env(api_key_failures_per_key="2")
    key = create(external.table, roles)["key"]
    for _ in range(10):
        assert get(external, key).status_code == 200


def test_the_limiter_is_only_touched_on_the_event_loop_not_in_worker_threads(
    external, roles, monkeypatch
):
    """The limiter's dict has no lock. Its calls must all happen on one thread (the event loop)
    while the database lookup runs in a worker thread, so parallel requests cannot interleave
    inside it."""
    from policydesk_api.core.rate_limit import RateLimiter

    limiter_threads: set[int] = set()
    lookup_threads: set[int] = set()

    class Recording(RateLimiter):
        def retry_after(self, key, limit):
            limiter_threads.add(threading.get_ident())
            return super().retry_after(key, limit)

        def record(self, key):
            limiter_threads.add(threading.get_ident())
            return super().record(key)

    recording = Recording(900, 100)
    monkeypatch.setattr(api_key_auth, "get_api_key_limiter", lambda: recording)
    real_lookup = repository.get_by_hash

    def lookup(client, key_hash):
        lookup_threads.add(threading.get_ident())
        return real_lookup(client, key_hash)

    monkeypatch.setattr(repository, "get_by_hash", lookup)

    get(external, keys.generate_key().plaintext)

    assert len(limiter_threads) == 1
    assert lookup_threads and lookup_threads.isdisjoint(limiter_threads)


@pytest.mark.parametrize("failure", ["wrong scope", "wrong workspace"])
def test_use_is_not_recorded_when_the_scope_or_workspace_check_fails(external, roles, failure):
    key = create(external.table, roles)["key"]
    if failure == "wrong scope":
        response = get(external, key, path="admin")
    else:
        response = get(external, key, workspace=OTHER_WS)
    assert response.status_code == 403
    assert external.table.touches == 0
    assert external.table.rows[0]["last_used_at"] is None


def test_use_is_not_recorded_for_a_revoked_key(external, roles):
    created = create(external.table, roles)
    service.revoke_key(user("owner"), WS, created["id"])
    assert get(external, created["key"]).status_code == 401
    assert external.table.touches == 0


def test_the_key_itself_is_not_logged_when_rejected(external, caplog):
    bad = keys.generate_key().plaintext
    with caplog.at_level(logging.DEBUG):
        get(external, bad)
    assert bad not in caplog.text
    assert bad.removeprefix("pdk_live_") not in caplog.text


# ---- the management routes -----------------------------------------------------------------------


@pytest.fixture
def web(table, roles, monkeypatch):
    """The real app, signed in as whoever `act_as` names."""
    from policydesk_api.api.dependencies import get_current_user
    from policydesk_api.main import app

    current = {"who": "owner"}
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user(current["who"]))
    client = TestClient(app)
    client.act_as = lambda who: current.update(who=who)
    return client


def test_create_list_and_revoke_over_http(web):
    created = web.post(
        "/api/v1/api-keys",
        params={"workspace_id": WS},
        json={"name": "CI", "scopes": ["policies:read"], "expiresInDays": 90},
    )
    assert created.status_code == 201
    body = created.json()
    assert keys.looks_like_key(body["key"])
    assert body["name"] == "CI" and body["workspaceId"] == WS and body["expiresAt"]

    listed = web.get("/api/v1/api-keys", params={"workspace_id": WS})
    assert listed.status_code == 200
    assert [item["id"] for item in listed.json()] == [body["id"]]
    assert "key" not in listed.json()[0]

    revoked = web.post(f"/api/v1/api-keys/{body['id']}/revoke", params={"workspace_id": WS})
    assert revoked.status_code == 200
    assert revoked.json()["revokedAt"]


def test_the_response_that_carries_the_key_is_never_cached(web):
    created = web.post("/api/v1/api-keys", params={"workspace_id": WS}, json={"name": "CI"})
    assert created.status_code == 201
    assert created.headers["cache-control"] == "no-store"
    assert created.headers["pragma"] == "no-cache"


def test_the_expiry_defaults_to_90_days_when_left_out(web):
    with time_machine.travel(NOW, tick=False):
        created = web.post("/api/v1/api-keys", params={"workspace_id": WS}, json={"name": "CI"})
    assert created.status_code == 201
    assert created.json()["expiresAt"] == (NOW + timedelta(days=90)).isoformat()


@pytest.mark.parametrize("expires", [None, 0, 731, "soon", 1.5])
def test_a_missing_or_bad_expiry_is_422_never_a_key_that_lives_forever(web, table, expires):
    created = web.post(
        "/api/v1/api-keys",
        params={"workspace_id": WS},
        json={"name": "CI", "expiresInDays": expires},
    )
    assert created.status_code == 422
    assert table.rows == []


def test_the_scopes_default_to_read_only_policies(web):
    created = web.post("/api/v1/api-keys", params={"workspace_id": WS}, json={"name": "CI"})
    assert created.status_code == 201
    assert created.json()["scopes"] == ["policies:read"]


def test_a_reviewer_gets_403_on_every_management_route(web):
    web.act_as("reviewer")
    assert web.get("/api/v1/api-keys", params={"workspace_id": WS}).status_code == 403
    assert (
        web.post("/api/v1/api-keys", params={"workspace_id": WS}, json={"name": "x"}).status_code
        == 403
    )
    assert (
        web.post(f"/api/v1/api-keys/{uuid.uuid4()}/revoke", params={"workspace_id": WS}).status_code
        == 403
    )


def test_bad_bodies_are_422(web):
    url, params = "/api/v1/api-keys", {"workspace_id": WS}
    assert web.post(url, params=params, json={}).status_code == 422
    assert web.post(url, params=params, json={"name": "x", "scopes": ["admin"]}).status_code == 422
    assert web.post(url, params=params, json={"name": "x", "expiresInDays": 0}).status_code == 422
    assert web.post(url, params=params, json={"name": "x\u0000y"}).status_code == 422


def test_management_routes_take_a_session_and_refuse_an_api_key(table, roles, monkeypatch):
    """Real get_current_user, with only Supabase's token check faked: a session works (control),
    an API key is refused by that check, and nothing falls through to a network error."""
    from policydesk_api.api import dependencies
    from policydesk_api.main import app

    monkeypatch.setattr(dependencies.sessions, "require_live", lambda *args: "session")
    good = session_token("owner")
    seen: list[str] = []

    class FakeAuth:
        def get_user(self, token):
            seen.append(token)
            if token != good:
                raise ValueError("invalid JWT")
            meta = {"full_name": "Owner"}
            return SimpleNamespace(
                user=SimpleNamespace(
                    id="owner", email="o@example.com", user_metadata=meta, created_at=None
                )
            )

    monkeypatch.setattr(
        dependencies,
        "create_user_client",
        lambda token: SimpleNamespace(auth=FakeAuth(), postgrest=MagicMock()),
    )
    monkeypatch.setattr(service, "get_admin_client", MagicMock())
    client = TestClient(app)
    key = create(table, roles)["key"]

    session = client.get(
        "/api/v1/api-keys", params={"workspace_id": WS}, headers={"Authorization": f"Bearer {good}"}
    )
    with_key = client.get(
        "/api/v1/api-keys", params={"workspace_id": WS}, headers={"Authorization": f"Bearer {key}"}
    )

    assert session.status_code == 200
    assert with_key.status_code == 401
    assert seen == [good, key]  # the key really reached the session check and failed there


# ---- concurrency: lookups really overlap -----------------------------------------------------------


@pytest.fixture
def anyio_backend():
    return "asyncio"


def slow_lookups(monkeypatch, seconds: float = 0.15):
    """Replace the database lookup with one that takes a while, counting calls and overlap."""
    stats = SimpleNamespace(calls=0, running=0, peak=0, lock=threading.Lock())

    def lookup(client, key_hash):
        with stats.lock:
            stats.calls += 1
            stats.running += 1
            stats.peak = max(stats.peak, stats.running)
        time.sleep(seconds)
        with stats.lock:
            stats.running -= 1
        return None

    monkeypatch.setattr(repository, "get_by_hash", lookup)
    return stats


async def burst(external, keys_to_send: list[str]) -> list:
    import anyio
    import httpx

    transport = httpx.ASGITransport(app=external.app)
    results: list = [None] * len(keys_to_send)

    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as client:

        async def one(index: int, key: str) -> None:
            results[index] = await client.get(
                f"/ext/workspaces/{WS}/policies", headers={"Authorization": f"Bearer {key}"}
            )

        async with anyio.create_task_group() as group:
            for index, key in enumerate(keys_to_send):
                group.start_soon(one, index, key)
    return results


@pytest.mark.anyio
async def test_parallel_requests_with_the_same_bad_key_share_one_lookup(
    external, monkeypatch, settings_env
):
    settings_env(api_key_failures_per_key="3")
    stats = slow_lookups(monkeypatch)
    bad = keys.generate_key().plaintext

    first = await burst(external, [bad] * 8)

    assert stats.calls == 1  # not eight database lookups
    assert [r.status_code for r in first] == [401] * 8
    # Every one of the eight failures was counted, so the next attempt is already limited.
    assert (await burst(external, [bad]))[0].status_code == 429
    assert stats.calls == 1


@pytest.mark.anyio
async def test_the_number_of_lookups_running_at_once_is_bounded(
    external, monkeypatch, settings_env
):
    settings_env(api_key_max_concurrent_lookups="3")
    stats = slow_lookups(monkeypatch)

    results = await burst(external, [keys.generate_key().plaintext for _ in range(12)])

    codes = [r.status_code for r in results]
    assert stats.peak <= 3
    assert codes.count(401) == stats.calls <= 3
    assert codes.count(429) == 12 - stats.calls
    assert all(r.headers["retry-after"] == "1" for r in results if r.status_code == 429)


@pytest.mark.anyio
async def test_a_valid_key_still_works_in_a_burst_of_its_own_requests(external, roles):
    key = create(external.table, roles)["key"]

    results = await burst(external, [key] * 20)

    assert [r.status_code for r in results] == [200] * 20


def test_when_the_limiter_is_full_the_oldest_entry_is_evicted_and_new_failures_are_tracked():
    from policydesk_api.core.rate_limit import BoundedRateLimiter

    now = [0.0]
    limiter = BoundedRateLimiter(900, 3, clock=lambda: now[0])
    for index in range(3):
        limiter.record(f"flood-{index}")
        now[0] += 1

    limiter.record("revoked-key")  # at capacity: the oldest bucket makes room

    assert len(limiter._attempts) == 3
    assert "flood-0" not in limiter._attempts
    for _ in range(2):
        limiter.record("revoked-key")
    assert limiter.retry_after("revoked-key", 3) is not None


def test_a_full_limiter_does_not_rescan_its_entries_on_every_new_failure():
    from policydesk_api.core.rate_limit import BoundedRateLimiter

    class Counting(BoundedRateLimiter):
        scans = 0

        def _sweep(self, now):
            type(self).scans += 1
            return super()._sweep(now)

    limiter = Counting(900, 50)
    for index in range(500):
        limiter.record(f"k{index}")
    assert Counting.scans == 0
    assert len(limiter._attempts) == 50


# ---- transport, forwarded headers, input strictness, paging --------------------------------------


def test_a_key_sent_over_plain_http_from_another_machine_is_refused_before_any_lookup(
    external, roles, monkeypatch
):
    key = create(external.table, roles)["key"]
    lookups = MagicMock()
    monkeypatch.setattr(repository, "get_by_hash", lookups)
    plain = TestClient(external.app, base_url="http://testserver")  # peer "testclient": not local

    refused = plain.get(
        f"/ext/workspaces/{WS}/policies", headers={"Authorization": f"Bearer {key}"}
    )

    assert refused.status_code == 400
    assert "HTTPS" in refused.json()["detail"]
    lookups.assert_not_called()


@pytest.mark.parametrize("peer", ["127.0.0.1", "::1"])
def test_plain_http_is_fine_from_this_machine_for_example_a_tls_proxy_beside_the_api(
    external, roles, peer
):
    key = create(external.table, roles)["key"]
    local = TestClient(external.app, base_url="http://testserver", client=(peer, 50000))

    response = local.get(
        f"/ext/workspaces/{WS}/policies", headers={"Authorization": f"Bearer {key}"}
    )

    assert response.status_code == 200


def test_the_tls_requirement_can_be_switched_off_for_a_trusted_network(
    external, roles, settings_env
):
    settings_env(api_key_require_tls="false")
    key = create(external.table, roles)["key"]
    plain = TestClient(external.app, base_url="http://testserver")

    assert (
        plain.get(
            f"/ext/workspaces/{WS}/policies", headers={"Authorization": f"Bearer {key}"}
        ).status_code
        == 200
    )


def test_forwarded_headers_do_not_change_the_address_failures_are_counted_for(
    external, settings_env
):
    """The limiter keys on the socket peer; a caller cannot dodge it by naming another address."""
    settings_env(api_key_failures_per_key="2")
    bad = keys.generate_key().plaintext
    codes = [
        external.client.get(
            f"/ext/workspaces/{WS}/policies",
            headers={"Authorization": f"Bearer {bad}", "X-Forwarded-For": f"203.0.113.{index}"},
        ).status_code
        for index in range(4)
    ]
    assert codes == [401, 401, 429, 429]


@pytest.mark.parametrize("expires", [True, False, "90", "1", 90.0])
def test_the_expiry_must_be_a_real_integer_not_a_bool_or_a_numeric_string(web, table, expires):
    created = web.post(
        "/api/v1/api-keys",
        params={"workspace_id": WS},
        json={"name": "CI", "expiresInDays": expires},
    )
    assert created.status_code == 422
    assert table.rows == []


def test_the_listing_is_bounded_and_can_be_paged(web, table, roles):
    for index in range(7):
        create(table, roles, name=f"key {index}")

    first = web.get("/api/v1/api-keys", params={"workspace_id": WS, "limit": 3}).json()
    rest = web.get("/api/v1/api-keys", params={"workspace_id": WS, "limit": 3, "offset": 3}).json()
    default = web.get("/api/v1/api-keys", params={"workspace_id": WS}).json()

    assert [k["name"] for k in first] == ["key 0", "key 1", "key 2"]
    assert [k["name"] for k in rest] == ["key 3", "key 4", "key 5"]
    assert len(default) == 7
    for bad in ({"limit": 0}, {"limit": 201}, {"offset": -1}):
        response = web.get("/api/v1/api-keys", params={"workspace_id": WS, **bad})
        assert response.status_code == 422


def test_the_key_digest_travels_in_a_post_body_not_in_a_url():
    client = MagicMock()
    client.rpc.return_value.execute.return_value.data = [{"id": "k1", "key_hash": "h" * 64}]

    row = repository.get_by_hash(client, "h" * 64)

    assert row == {"id": "k1", "key_hash": "h" * 64}
    client.rpc.assert_called_once_with("find_api_key", {"p_key_hash": "h" * 64})
    client.table.assert_not_called()  # the table builder is what puts filters in the URL


def test_an_unknown_digest_is_none():
    client = MagicMock()
    client.rpc.return_value.execute.return_value.data = []
    assert repository.get_by_hash(client, "0" * 64) is None


def test_last_used_is_written_by_one_database_function_that_only_moves_it_forward():
    client = MagicMock()

    repository.touch_last_used(client, "key-1")

    client.rpc.assert_called_once_with("touch_api_key", {"p_key_id": "key-1"})
    client.table.assert_not_called()


def test_a_stale_write_cannot_move_last_used_backwards(table, roles):
    created = create(table, roles)
    row = table.rows[0]
    row["last_used_at"] = (NOW + timedelta(minutes=1)).isoformat()
    with time_machine.travel(NOW, tick=False):
        table.touch_last_used(None, created["id"])
    assert row["last_used_at"] == (NOW + timedelta(minutes=1)).isoformat()


# ---- the scanner scope ---------------------------------------------------------------------------


def test_a_scanner_key_holds_the_scanner_scope_and_nothing_else(table, roles):
    created = create(table, roles, scopes=["scanner:policies:read"])

    assert created["scopes"] == ["scanner:policies:read"]
    assert table.rows[0]["scopes"] == ["scanner:policies:read"]
    assert keys.is_scanner_scope("scanner:policies:read")
    assert not keys.is_scanner_scope("policies:read")


@pytest.mark.parametrize(
    "scopes",
    [
        ["policies:read", "scanner:policies:read"],
        ["scanner:policies:read", "policies:read"],
        ["scanner:policies:read", "scanner:policies:read", "policies:read"],
    ],
)
def test_a_scanner_scope_cannot_be_mixed_with_another_scope(table, roles, scopes):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, scopes=scopes)

    assert refused.value.status_code == 422
    assert "scanner" in refused.value.detail.lower()
    assert table.rows == []


def test_repeating_the_scanner_scope_is_the_same_as_naming_it_once(table, roles):
    created = create(table, roles, scopes=["scanner:policies:read", "scanner:policies:read"])

    assert created["scopes"] == ["scanner:policies:read"]


@pytest.mark.parametrize("who", ["owner", "admin"])
def test_owners_and_security_admins_create_scanner_keys(table, roles, who):
    assert create(table, roles, who, scopes=["scanner:policies:read"])["scopes"] == [
        "scanner:policies:read"
    ]


@pytest.mark.parametrize("who", ["reviewer", "outsider"])
def test_reviewers_and_strangers_cannot_create_scanner_keys(table, roles, who):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, who, scopes=["scanner:policies:read"])
    assert refused.value.status_code == 403


@pytest.mark.parametrize("days", [0, 731, None])
def test_a_scanner_key_needs_the_same_expiry_as_any_key(table, roles, days):
    with pytest.raises(HTTPException) as refused:
        create(table, roles, scopes=["scanner:policies:read"], expires_in_days=days)
    assert refused.value.status_code == 422
    assert table.rows == []
