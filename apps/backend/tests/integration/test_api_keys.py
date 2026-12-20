"""Workspace API keys against a real database: what is stored, who can reach it, and the
external-route auth end to end."""

import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from policydesk_api.api.api_key_auth import ApiKeyPrincipal, require_api_key


def in_days(days: int) -> str:
    return (datetime.now(UTC) + timedelta(days=days)).isoformat()


def make_key(person, workspace, **body) -> dict:
    response = person.post("/api-keys", workspace, json={"name": "CI scanner", **body})
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def external(api):
    app = FastAPI()

    @app.get("/ext/workspaces/{workspace_id}/policies")
    def read(
        principal: Annotated[ApiKeyPrincipal, Depends(require_api_key("policies:read"))],
    ) -> dict:
        return {"workspace": principal.workspace_id}

    with TestClient(app) as client:
        yield client


def read_with(external, key: str, workspace: str):
    return external.get(
        f"/ext/workspaces/{workspace}/policies", headers={"Authorization": f"Bearer {key}"}
    )


def test_the_database_holds_only_the_hash_of_the_key(team, db):
    created = make_key(team.admin, team.workspace)

    rows = db.select("api_keys", workspace_id=team.workspace)

    assert len(rows) == 1
    assert rows[0]["key_hash"] == hashlib.sha256(created["key"].encode()).hexdigest()
    assert created["key"] not in json.dumps(rows)
    assert rows[0]["created_by"] == team.admin.id
    assert rows[0]["scopes"] == ["policies:read"]
    listed = team.admin.get("/api-keys", team.workspace).json()
    assert created["key"] not in json.dumps(listed)
    assert "keyHash" not in listed[0] and "key_hash" not in listed[0]


def test_nobody_can_reach_the_table_through_the_data_api(team, db, anon):
    created = make_key(team.admin, team.workspace)
    row = {
        "workspace_id": team.workspace,
        "name": "sneaky",
        "prefix": "pdk_live_abcd",
        "key_hash": "0" * 64,
        "expires_at": in_days(30),
    }

    for who in (team.admin.rest, team.member.rest, anon):
        assert not who.http.get("api_keys", params={"select": "*"}).is_success
        assert not who.insert("api_keys", row).is_success
        patched = who.update("api_keys", {"revoked_at": None}, id=created["id"])
        assert not patched.is_success
        assert not who.delete("api_keys", id=created["id"]).is_success

    assert len(db.select("api_keys", workspace_id=team.workspace)) == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"key_hash": "not-a-hash"},
        {"key_hash": "A" * 64},
        {"prefix": "sk_live_abcd"},
        {"name": "   "},
        {"scopes": []},
        {"scopes": ["policies:write"]},
        {"expires_at": None},
        {"expires_at": "9999-01-01T00:00:00Z"},
        {"expires_at": "2030-01-01"},
    ],
)
def test_the_database_refuses_malformed_rows(team, db, bad):
    row = {
        "workspace_id": team.workspace,
        "name": "ok",
        "prefix": "pdk_live_abcd",
        "key_hash": "a" * 64,
        "expires_at": in_days(30),
        **bad,
    }
    assert not db.insert("api_keys", row).is_success


def test_a_key_without_an_expiry_cannot_be_inserted_even_with_the_service_role(team, db):
    row = {
        "workspace_id": team.workspace,
        "name": "forever",
        "prefix": "pdk_live_abcd",
        "key_hash": "c" * 64,
    }
    assert db.insert("api_keys", row).status_code == 400
    assert db.select("api_keys", workspace_id=team.workspace) == []


def test_the_api_defaults_to_90_days_and_refuses_no_expiry(team, db):
    created = make_key(team.admin, team.workspace)
    row = db.select("api_keys", id=created["id"])[0]
    stored = datetime.fromisoformat(row["expires_at"])
    created_at = datetime.fromisoformat(row["created_at"])
    assert timedelta(days=89, hours=23) < stored - created_at <= timedelta(days=90, minutes=1)

    for bad in (None, 0, 731):
        response = team.admin.post(
            "/api-keys", team.workspace, json={"name": "x", "expiresInDays": bad}
        )
        assert response.status_code == 422


def test_a_hash_can_only_belong_to_one_key(team, db):
    row = {
        "workspace_id": team.workspace,
        "name": "ok",
        "prefix": "pdk_live_abcd",
        "key_hash": "b" * 64,
        "expires_at": in_days(30),
    }
    assert db.insert("api_keys", row).is_success
    assert db.insert("api_keys", row).status_code == 409


def test_a_key_reads_its_workspace_and_records_when_it_was_used(team, db, external):
    created = make_key(team.admin, team.workspace)

    response = read_with(external, created["key"], team.workspace)

    assert response.status_code == 200
    assert response.json() == {"workspace": team.workspace}
    row = db.select("api_keys", id=created["id"])[0]
    assert row["last_used_at"] is not None


def test_revoking_cuts_a_key_off_immediately(team, external):
    created = make_key(team.admin, team.workspace)
    assert read_with(external, created["key"], team.workspace).status_code == 200

    revoked = team.admin.post(f"/api-keys/{created['id']}/revoke", team.workspace)
    assert revoked.status_code == 200 and revoked.json()["revokedAt"]

    assert read_with(external, created["key"], team.workspace).status_code == 401


def test_an_expired_key_is_refused(team, db, external):
    created = make_key(team.admin, team.workspace, expiresInDays=1)
    assert read_with(external, created["key"], team.workspace).status_code == 200

    past = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    assert db.update("api_keys", {"expires_at": past}, id=created["id"]).is_success

    assert read_with(external, created["key"], team.workspace).status_code == 401


def test_a_key_cannot_read_another_workspace(team, person, external):
    created = make_key(team.admin, team.workspace)
    stranger = person("Other")
    other_workspace = stranger.new_workspace("Other team")

    assert read_with(external, created["key"], other_workspace).status_code == 403
    assert read_with(external, created["key"], str(uuid.uuid4())).status_code == 403


def test_a_key_of_another_workspace_cannot_be_revoked_through_this_one(team, person):
    other = person("Other")
    other_workspace = other.new_workspace("Other team")
    theirs = make_key(other, other_workspace)

    response = team.admin.post(f"/api-keys/{theirs['id']}/revoke", team.workspace)

    assert response.status_code == 404
    assert other.get("/api-keys", other_workspace).json()[0]["revokedAt"] is None


def test_a_reviewer_cannot_list_keys(team):
    make_key(team.admin, team.workspace)
    assert team.member.get("/api-keys", team.workspace).status_code == 403


def test_the_database_caps_active_keys_at_25_and_a_revoke_frees_a_slot(team, db):
    first = make_key(team.admin, team.workspace)
    for _ in range(24):
        make_key(team.admin, team.workspace)

    refused = team.admin.post("/api-keys", team.workspace, json={"name": "one too many"})
    assert refused.status_code == 409
    assert "25 active API keys" in refused.json()["detail"]
    assert len(db.select("api_keys", workspace_id=team.workspace)) == 25

    assert team.admin.post(f"/api-keys/{first['id']}/revoke", team.workspace).status_code == 200
    assert (
        team.admin.post("/api-keys", team.workspace, json={"name": "fits now"}).status_code == 201
    )


def test_the_cap_holds_when_creates_race(team, db):
    from concurrent.futures import ThreadPoolExecutor

    for _ in range(23):
        make_key(team.admin, team.workspace)

    def create(index: int) -> int:
        return team.admin.post(
            "/api-keys", team.workspace, json={"name": f"race {index}"}
        ).status_code

    with ThreadPoolExecutor(max_workers=6) as pool:
        statuses = sorted(pool.map(create, range(6)))

    assert statuses == [201, 201, 409, 409, 409, 409]
    assert len(db.select("api_keys", workspace_id=team.workspace)) == 25


def test_the_response_that_returns_the_key_is_not_cacheable(team):
    response = team.admin.post("/api-keys", team.workspace, json={"name": "CI"})
    assert response.headers["cache-control"] == "no-store"
