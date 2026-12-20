"""Workspace API keys: key format, hashing, management rules and the external-route auth.

The database is replaced by an in-memory store that behaves like the `api_keys` table; the role
checks run for real against fake memberships.
"""

import base64
import hashlib
import json
import logging
import threading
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

    def list_keys(self, client, workspace_id: str) -> list[dict]:
        return [dict(r) for r in self.rows if r["workspace_id"] == workspace_id]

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

    def touch_last_used(self, client, key_id: str, now_iso: str) -> None:
        self.touches += 1
        for row in self.rows:
            if row["id"] == key_id:
                row["last_used_at"] = now_iso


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

    return SimpleNamespace(client=TestClient(app), table=table)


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


def test_a_user_session_token_is_not_an_api_key(external):
    assert get(external, "eyJhbGciOiJIUzI1NiJ9.e30.signature").status_code == 401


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


def test_management_routes_are_not_reachable_with_an_api_key(web, table, roles):
    key = create(table, roles)["key"]
    web.act_as("owner")
    # An API key is not a user session: the management routes still ask for a signed-in user.
    from policydesk_api.api.dependencies import get_current_user
    from policydesk_api.main import app

    app.dependency_overrides.pop(get_current_user, None)
    response = TestClient(app).get(
        "/api/v1/api-keys", params={"workspace_id": WS}, headers={"Authorization": f"Bearer {key}"}
    )
    assert response.status_code == 401
