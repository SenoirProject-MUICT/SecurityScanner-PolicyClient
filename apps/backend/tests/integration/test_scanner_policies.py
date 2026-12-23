"""Workspace keys on the policies routes, against a real database: the scanner's fetch-all
(GET .../scanner/policies) and the paginated list (GET .../policies) used with a key."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from tests.conftest import clear_caches

ON = "2026-12-20"


@pytest.fixture
def https(api):
    """The real app, reached over HTTPS (keys are refused on plain HTTP from another machine)."""
    from policydesk_api.main import app

    with TestClient(app, base_url="https://testserver") as client:
        yield client


def make_key(person, workspace: str, scope: str = "scanner:policies:read", **body) -> dict:
    response = person.post("/api-keys", workspace, json={"name": "key", "scopes": [scope], **body})
    assert response.status_code == 201, response.text
    return response.json()


def scanner(https, key: str, workspace: str, **kwargs):
    headers = {"Authorization": f"Bearer {key}", **kwargs.pop("headers", {})}
    return https.get(
        f"/api/v1/workspaces/{workspace}/scanner/policies",
        params={"on": ON, **kwargs.pop("params", {})},
        headers=headers,
        **kwargs,
    )


def scanner_short(https, key: str, **kwargs):
    headers = {"Authorization": f"Bearer {key}", **kwargs.pop("headers", {})}
    return https.get(
        "/api/v1/scanner/policies",
        params={"on": ON, **kwargs.pop("params", {})},
        headers=headers,
        **kwargs,
    )


def listing(https, key: str, workspace: str, **params):
    return https.get(
        f"/api/v1/workspaces/{workspace}/policies",
        params=params,
        headers={"Authorization": f"Bearer {key}"},
    )


def insert_policies(db, workspace: str, owner, specs: list[dict]) -> list[dict]:
    """Rows straight into the table with the service role, in chunks."""
    rows = [
        {
            "workspace_id": workspace,
            "owner_id": owner.id,
            "created_by": owner.name,
            "description": "Do the right thing.",
            "labels": ["security"],
            "effective_from": None,
            "effective_until": None,
            "severity": "medium",
            **spec,
        }
        for spec in specs
    ]
    inserted: list[dict] = []
    for start in range(0, len(rows), 500):
        response = db.insert("policies", rows[start : start + 500])
        assert response.status_code == 201, response.text
        inserted.extend(response.json())
    return inserted


def spec(name: str, status: str = "active", **extra) -> dict:
    return {"name": name, "status": status, **extra}


def test_one_call_returns_a_workspace_of_1500_policies_in_id_order_without_unreviewed_ones(
    team, db, https
):
    specs = [spec(f"Policy {i:04d}", "active" if i % 3 else "inactive") for i in range(1500)]
    specs += [spec(f"{s} policy", s) for s in ("draft", "pending", "rejected") for _ in range(4)]
    team.admin.review(team.workspace, True)  # a workspace with review off cannot hold these
    insert_policies(db, team.workspace, team.admin, specs)
    key = make_key(team.admin, team.workspace)["key"]

    response = scanner(https, key, team.workspace)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == len(body["policies"]) == 1500
    ids = [p["id"] for p in body["policies"]]
    assert ids == sorted(ids) and len(set(ids)) == 1500
    assert {p["status"] for p in body["policies"]} == {"active", "inactive"}
    assert all(p["enabled"] == (p["status"] == "active") for p in body["policies"])
    assert response.headers["etag"] == f'W/"{body["contentHash"]}"'
    assert body["workspaceId"] == team.workspace and body["asOf"] == ON
    first = body["policies"][0]
    assert first["version"] == 1 and first["labels"] == ["security"]
    assert "ownerId" not in first and "createdBy" not in first


def test_repeating_with_if_none_match_is_a_304_and_an_edit_makes_it_a_200(team, db, https):
    rows = insert_policies(db, team.workspace, team.admin, [spec("One"), spec("Two")])
    key = make_key(team.admin, team.workspace)["key"]
    first = scanner(https, key, team.workspace)
    etag = first.headers["etag"]

    same = scanner(https, key, team.workspace, headers={"If-None-Match": etag})
    assert same.status_code == 304 and same.content == b""

    # a material edit bumps the version, as the database requires
    edit = {"name": "One, renamed", "version": 2}
    assert db.update("policies", edit, id=rows[0]["id"]).is_success
    changed = scanner(https, key, team.workspace, headers={"If-None-Match": etag})
    assert changed.status_code == 200
    assert changed.headers["etag"] != etag
    assert changed.json()["contentHash"] != first.json()["contentHash"]


def test_the_date_window_decides_enabled_and_changes_the_hash(team, db, https):
    insert_policies(
        db,
        team.workspace,
        team.admin,
        [
            spec("Always"),
            spec("Starts today", effective_from=ON),
            spec("Ends today", effective_until=ON),
            spec("Scheduled", effective_from="2026-12-21"),
            spec("Expired", effective_until="2026-12-19"),
        ],
    )
    key = make_key(team.admin, team.workspace)["key"]

    today = scanner(https, key, team.workspace).json()
    tomorrow = scanner(https, key, team.workspace, params={"on": "2026-12-21"}).json()

    enabled = {p["name"]: p["enabled"] for p in today["policies"]}
    assert enabled == {
        "Always": True,
        "Starts today": True,
        "Ends today": True,
        "Scheduled": False,
        "Expired": False,
    }
    assert {p["name"] for p in tomorrow["policies"] if p["enabled"]} == {
        "Always",
        "Starts today",
        "Scheduled",
    }
    assert today["contentHash"] != tomorrow["contentHash"]


def test_a_gzipped_response_decodes_to_the_same_policies_with_the_same_etag(team, db, https):
    insert_policies(
        db,
        team.workspace,
        team.admin,
        [spec(f"P{i:03d}", description="Rule. " * 60) for i in range(80)],
    )
    key = make_key(team.admin, team.workspace)["key"]

    plain = scanner(https, key, team.workspace, headers={"Accept-Encoding": "identity"})
    zipped = scanner(https, key, team.workspace, headers={"Accept-Encoding": "gzip"})

    assert zipped.headers["content-encoding"] == "gzip"
    assert zipped.headers["etag"] == plain.headers["etag"]
    assert zipped.num_bytes_downloaded < len(plain.content) / 3
    assert zipped.json()["policies"] == plain.json()["policies"]


def test_over_the_row_limit_is_a_413_not_a_partial_list(team, db, https, monkeypatch):
    from policydesk_api.services import scanner_policies

    monkeypatch.setattr(scanner_policies, "MAX_POLICIES", 10)
    insert_policies(db, team.workspace, team.admin, [spec(f"P{i}") for i in range(11)])
    key = make_key(team.admin, team.workspace)["key"]

    refused = scanner(https, key, team.workspace)

    assert refused.status_code == 413
    assert set(refused.json()) == {"detail"}
    monkeypatch.setattr(scanner_policies, "MAX_POLICIES", 11)
    assert scanner(https, key, team.workspace).json()["count"] == 11


def test_keys_are_isolated_between_workspaces(team, person, db, https):
    other_owner = person("Other")
    other_workspace = other_owner.new_workspace("Other team")
    mine = insert_policies(db, team.workspace, team.admin, [spec("Mine")])[0]
    theirs = insert_policies(db, other_workspace, other_owner, [spec("Theirs")])[0]
    my_key = make_key(team.admin, team.workspace)["key"]
    their_key = make_key(other_owner, other_workspace)["key"]

    mine_back = scanner(https, my_key, team.workspace).json()["policies"]
    theirs_back = scanner(https, their_key, other_workspace).json()["policies"]
    assert [p["id"] for p in mine_back] == [mine["id"]]
    assert [p["id"] for p in theirs_back] == [theirs["id"]]
    for url_workspace in (other_workspace, str(uuid.uuid4()), other_workspace.upper()):
        refused = scanner(https, my_key, url_workspace)
        assert refused.status_code == 403, refused.text
        assert theirs["id"] not in refused.text


def test_the_short_address_is_isolated_between_workspaces_and_never_takes_a_workspace_id(
    team, person, db, https
):
    other_owner = person("Other")
    other_workspace = other_owner.new_workspace("Other team")
    mine = insert_policies(db, team.workspace, team.admin, [spec("Mine")])[0]
    theirs = insert_policies(db, other_workspace, other_owner, [spec("Theirs")])[0]
    my_key = make_key(team.admin, team.workspace)["key"]
    their_key = make_key(other_owner, other_workspace)["key"]

    mine_back = scanner_short(https, my_key)
    theirs_back = scanner_short(https, their_key)
    assert mine_back.status_code == 200, mine_back.text
    assert theirs_back.status_code == 200, theirs_back.text
    assert [p["id"] for p in mine_back.json()["policies"]] == [mine["id"]]
    assert [p["id"] for p in theirs_back.json()["policies"]] == [theirs["id"]]
    # A workspace_id in the query string or in a header is ignored: the key decides.
    for response in (
        scanner_short(https, my_key, params={"workspace_id": other_workspace}),
        scanner_short(https, my_key, headers={"workspace_id": other_workspace}),
    ):
        assert response.status_code == 200, response.text
        assert [p["id"] for p in response.json()["policies"]] == [mine["id"]]
        assert theirs["id"] not in response.text


def test_the_short_and_long_addresses_give_the_same_body_and_etag_and_share_the_quota(
    team, db, https, monkeypatch
):
    monkeypatch.setenv("POLICYDESK_SCANNER_POLICY_REQUESTS_PER_MINUTE", "7")
    clear_caches()
    insert_policies(
        db,
        team.workspace,
        team.admin,
        [
            spec("One", severity="low"),
            spec("Default"),
            spec("High", severity="high", effective_from="2026-12-21"),
            spec("Off", "inactive", severity="high"),
        ],
    )
    key = make_key(team.admin, team.workspace)["key"]

    long = scanner(https, key, team.workspace)
    short = scanner_short(https, key)
    assert long.status_code == short.status_code == 200
    assert long.headers["etag"] == short.headers["etag"]
    assert long.json()["contentHash"] == short.json()["contentHash"]
    assert long.json()["policies"] == short.json()["policies"]
    severities = {p["name"]: p["severity"] for p in short.json()["policies"]}
    assert severities == {"One": "low", "Default": "medium", "High": "high", "Off": "high"}
    # With the enabled filter both addresses still agree on what is inside the window.
    long_on = scanner(https, key, team.workspace, params={"enabled": "true"})
    short_on = scanner_short(https, key, params={"enabled": "true"})
    assert long_on.status_code == short_on.status_code == 200
    assert long_on.json()["policies"] == short_on.json()["policies"]
    assert long_on.headers["etag"] == short_on.headers["etag"]
    assert {p["name"] for p in short_on.json()["policies"]} == {"One", "Default"}
    # A 304 is checked after the key and counts against the same shared allowance.
    assert (
        scanner_short(https, key, headers={"If-None-Match": long.headers["etag"]}).status_code
        == 304
    )
    assert scanner(https, key, team.workspace).status_code == 200
    assert scanner_short(https, key).status_code == 200
    # Both addresses are then limited: one quota for the two of them.
    assert scanner_short(https, key).status_code == 429
    assert scanner(https, key, team.workspace).status_code == 429
    assert 1 <= int(scanner_short(https, key).headers["retry-after"]) <= 60


def test_scope_enforcement_both_ways_and_user_sessions_never_work_on_the_scanner_route(
    team, db, https
):
    insert_policies(db, team.workspace, team.admin, [spec("One")])
    scanner_key = make_key(team.admin, team.workspace)["key"]
    read_key = make_key(team.admin, team.workspace, "policies:read")["key"]

    assert scanner(https, scanner_key, team.workspace).status_code == 200
    assert scanner(https, read_key, team.workspace).status_code == 403
    assert listing(https, read_key, team.workspace).status_code == 200
    assert listing(https, scanner_key, team.workspace).status_code == 403
    for session in (team.admin.token, team.member.token):
        refused = scanner(https, session, team.workspace)
        assert refused.status_code == 401, refused.text
    assert https.get(f"/api/v1/workspaces/{team.workspace}/scanner/policies").status_code == 401


def test_revoked_and_expired_keys_are_401_on_both_routes(team, db, https):
    revoked = make_key(team.admin, team.workspace)
    expired = make_key(team.admin, team.workspace, "policies:read", expiresInDays=1)
    assert scanner(https, revoked["key"], team.workspace).status_code == 200
    assert team.admin.post(f"/api-keys/{revoked['id']}/revoke", team.workspace).status_code == 200
    past = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    assert db.update("api_keys", {"expires_at": past}, id=expired["id"]).is_success

    assert scanner(https, revoked["key"], team.workspace).status_code == 401
    assert listing(https, expired["key"], team.workspace).status_code == 401
    old_etag = '"' + "0" * 64 + '"'
    revoked_with_etag = scanner(
        https, revoked["key"], team.workspace, headers={"If-None-Match": old_etag}
    )
    assert revoked_with_etag.status_code == 401


def test_a_key_over_plain_http_from_another_machine_is_refused(team, api):
    from policydesk_api.main import app

    key = make_key(team.admin, team.workspace)["key"]
    with TestClient(app, base_url="http://testserver", client=("203.0.113.9", 5000)) as plain:
        response = plain.get(
            f"/api/v1/workspaces/{team.workspace}/scanner/policies",
            headers={"Authorization": f"Bearer {key}"},
        )

    assert response.status_code == 400


def test_a_key_on_the_paginated_list_reads_active_and_inactive_but_never_unreviewed_ones(
    team, db, https
):
    team.admin.review(team.workspace, True)  # a workspace with review off cannot hold these
    insert_policies(
        db,
        team.workspace,
        team.admin,
        [
            spec("Active"),
            spec("Inactive", "inactive"),
            spec("Draft", "draft"),
            spec("Pending", "pending"),
            spec("Rejected", "rejected"),
        ],
    )
    key = make_key(team.admin, team.workspace, "policies:read")["key"]

    active = listing(https, key, team.workspace, on=ON)
    inactive = listing(https, key, team.workspace, status="inactive")

    assert [p["name"] for p in active.json()["items"]] == ["Active"]
    assert [p["name"] for p in inactive.json()["items"]] == ["Inactive"]
    assert active.json()["items"][0]["createdByAvatarUrl"] is None
    for status in ("draft", "pending", "rejected"):
        refused = listing(https, key, team.workspace, status=status)
        assert refused.status_code == 403, status
        assert refused.json() == {"detail": "API keys can read active and inactive policies only."}


def test_a_signed_in_member_still_uses_the_paginated_list_and_sees_every_status(team, db, https):
    insert_policies(db, team.workspace, team.admin, [spec("Active"), spec("Draft", "draft")])

    for person in (team.admin, team.member):
        mine = https.get(
            f"/api/v1/workspaces/{team.workspace}/policies",
            params={"status": "draft"},
            headers={"Authorization": f"Bearer {person.token}"},
        )
        assert mine.status_code == 200, mine.text
        assert [p["name"] for p in mine.json()["items"]] == ["Draft"]


def test_a_signed_in_stranger_is_still_refused_on_the_paginated_list(team, person, https):
    stranger = person("Stranger")

    response = https.get(
        f"/api/v1/workspaces/{team.workspace}/policies",
        headers={"Authorization": f"Bearer {stranger.token}"},
    )

    assert response.status_code == 403


def test_a_use_is_recorded_on_the_key(team, db, https):
    created = make_key(team.admin, team.workspace)
    assert db.select("api_keys", id=created["id"])[0]["last_used_at"] is None

    assert scanner(https, created["key"], team.workspace).status_code == 200

    # the write happens in a background task after the response; the TestClient has finished it
    assert db.select("api_keys", id=created["id"])[0]["last_used_at"] is not None


def test_each_key_has_its_own_request_limit_and_a_429_says_when_to_retry(
    team, db, https, monkeypatch
):
    monkeypatch.setenv("POLICYDESK_SCANNER_POLICY_REQUESTS_PER_MINUTE", "2")
    clear_caches()
    insert_policies(db, team.workspace, team.admin, [spec("One")])
    one = make_key(team.admin, team.workspace)["key"]
    two = make_key(team.admin, team.workspace)["key"]

    assert [scanner(https, one, team.workspace).status_code for _ in range(2)] == [200, 200]
    limited = scanner(https, one, team.workspace)

    assert limited.status_code == 429
    assert 1 <= int(limited.headers["retry-after"]) <= 60
    assert scanner(https, two, team.workspace).status_code == 200
