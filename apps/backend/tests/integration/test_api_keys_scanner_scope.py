"""The scanner scope in the database: a `scanner:*` scope is held alone, and nothing unknown is."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

CHECK_VIOLATION = "23514"


def row(workspace: str, scopes: list[str], suffix: str) -> dict:
    # The hash is unique across the whole table, and the database outlives each test.
    return {
        "workspace_id": workspace,
        "name": f"scope {suffix}",
        "prefix": "pdk_live_abcd",
        "key_hash": uuid.uuid4().hex * 2,
        "scopes": scopes,
        "expires_at": (datetime.now(UTC) + timedelta(days=30)).isoformat(),
    }


@pytest.mark.parametrize(
    ("scopes", "suffix"),
    [(["policies:read"], "1"), (["scanner:policies:read"], "2")],
)
def test_the_two_valid_shapes_are_accepted_by_the_service_role(team, db, scopes, suffix):
    response = db.insert("api_keys", row(team.workspace, scopes, suffix))

    assert response.status_code == 201, response.text
    assert response.json()[0]["scopes"] == scopes


@pytest.mark.parametrize(
    ("scopes", "suffix"),
    [
        (["policies:read", "scanner:policies:read"], "3"),
        (["scanner:policies:read", "policies:read"], "4"),
        (["scanner:records:write"], "5"),
        (["scanner:policies:read", "scanner:records:write"], "6"),
        (["scanner:policies:read", "scanner:policies:read"], "7"),
        ([], "8"),
    ],
)
def test_the_database_refuses_mixed_unknown_and_empty_scopes(team, db, scopes, suffix):
    response = db.insert("api_keys", row(team.workspace, scopes, suffix))

    assert response.status_code == 400, response.text
    assert response.json()["code"] == CHECK_VIOLATION, response.text
    assert db.select("api_keys", workspace_id=team.workspace) == []


def test_an_existing_key_cannot_be_widened_into_a_mixed_key(team, db):
    created = db.insert("api_keys", row(team.workspace, ["scanner:policies:read"], "9")).json()[0]

    widened = db.update(
        "api_keys", {"scopes": ["policies:read", "scanner:policies:read"]}, id=created["id"]
    )

    assert widened.status_code == 400 and widened.json()["code"] == CHECK_VIOLATION
    assert db.select("api_keys", id=created["id"])[0]["scopes"] == ["scanner:policies:read"]


def test_the_api_creates_a_scanner_key_and_refuses_a_mixed_one(team, db):
    created = team.admin.post(
        "/api-keys",
        team.workspace,
        json={"name": "Scanner", "scopes": ["scanner:policies:read"], "expiresInDays": 90},
    )
    mixed = team.admin.post(
        "/api-keys",
        team.workspace,
        json={"name": "Both", "scopes": ["policies:read", "scanner:policies:read"]},
    )

    assert created.status_code == 201, created.text
    assert created.json()["scopes"] == ["scanner:policies:read"]
    assert mixed.status_code == 422
    assert [r["scopes"] for r in db.select("api_keys", workspace_id=team.workspace)] == [
        ["scanner:policies:read"]
    ]
