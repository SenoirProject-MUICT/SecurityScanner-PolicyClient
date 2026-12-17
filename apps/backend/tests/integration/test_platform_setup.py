"""First-run setup and the Platform owner, against the real database.

The platform_setup row is one row for the whole database, so these tests share a worker (xdist_group)
and each starts from "setup needed" with a fresh code.
"""

import threading

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from policydesk_api import platform_cli
from policydesk_api.api.dependencies import PlatformOwner
from policydesk_api.services import platform_setup as setup
from tests.integration.conftest import API

# Same group as the GitHub App row tests: the wizard tests need both rows, so they must not run apart.
pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]


@pytest.fixture
def code(api) -> str:
    """Setup needed, with a known code (what `pnpm reset-platform-owner` leaves behind)."""
    issued = setup.issue_code(reset_owner=True)
    assert issued
    return issued


def setup_row(db) -> dict:
    response = db.http.get("platform_setup", params={"select": "*"})
    assert response.is_success, response.text
    [row] = response.json()
    return row


def owner_id(db) -> str | None:
    return setup_row(db)["owner_id"]


def claim(person, code):
    return person.post("/setup/claim", json={"code": code})


def test_the_first_claim_makes_that_user_the_platform_owner(api, person, db, code):
    ada = person("Ada")
    assert api.get(f"{API}/setup").json() == {"setupRequired": True}
    assert ada.get("/platform/me").json() == {"isPlatformOwner": False, "setupCompleted": False}

    response = claim(ada, code)

    assert response.status_code == 200, response.text
    assert owner_id(db) == ada.id
    assert ada.get("/platform/me").json() == {"isPlatformOwner": True, "setupCompleted": True}
    row = setup_row(db)
    assert row["setup_code_hash"] is None and row["claimed_at"]


def test_after_the_claim_every_setup_endpoint_is_404(api, person, code):
    ada, bob = person("Ada"), person("Bob")
    assert claim(ada, code).status_code == 200
    assert api.get(f"{API}/setup").status_code == 404
    assert api.post(f"{API}/setup/verify-code", json={"code": code}).status_code == 404
    assert claim(bob, code).status_code == 404
    assert bob.get("/platform/me").json() == {"isPlatformOwner": False, "setupCompleted": True}


def test_a_wrong_code_claims_nothing(person, db, code):
    ada = person("Ada")
    assert claim(ada, "AAAA-BBBB-CCCC-DDDD").status_code == 400
    assert owner_id(db) is None


def test_an_expired_code_claims_nothing(person, db, code):
    ada = person("Ada")
    db.update(
        "platform_setup", {"setup_code_expires_at": "2020-01-01T00:00:00+00:00"}, singleton="true"
    )
    assert claim(ada, code).status_code == 400
    assert owner_id(db) is None


def test_concurrent_claims_through_the_api_have_exactly_one_winner(person, db, code):
    people = [person(f"Racer{index}") for index in range(6)]
    start = threading.Barrier(len(people))
    results: dict[str, int] = {}

    def race(racer):
        start.wait()
        results[racer.id] = claim(racer, code).status_code

    threads = [threading.Thread(target=race, args=(racer,)) for racer in people]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    winners = [user for user, status in results.items() if status == 200]
    assert len(winners) == 1, results
    assert sorted(status for status in results.values() if status != 200) == [404] * 5
    assert owner_id(db) == winners[0]


def test_concurrent_claims_in_the_database_have_exactly_one_winner(person, db, code):
    """The SQL function alone, called at once from many connections: the row lock decides."""
    people = [person(f"Direct{index}") for index in range(8)]
    start = threading.Barrier(len(people))
    results: dict[str, str] = {}

    def race(racer):
        start.wait()
        response = db.rpc(
            "claim_platform_owner", {"p_user_id": racer.id, "p_code_hash": setup.hash_code(code)}
        )
        results[racer.id] = response.json()

    threads = [threading.Thread(target=race, args=(racer,)) for racer in people]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(results.values()) == ["claimed"] + ["completed"] * 7, results
    assert owner_id(db) == next(user for user, result in results.items() if result == "claimed")


def test_signed_in_users_cannot_touch_the_setup_row_directly(person, anon, db, code):
    ada = person("Ada")
    for rest in (ada.rest, anon):
        read = rest.http.get("platform_setup", params={"select": "*"})
        assert read.status_code in (401, 403) or read.json() == [], read.text
        changed = rest.update("platform_setup", {"owner_id": ada.id}, singleton="true")
        assert changed.status_code in (401, 403) or changed.json() == [], changed.text
        called = rest.rpc(
            "claim_platform_owner", {"p_user_id": ada.id, "p_code_hash": setup.hash_code(code)}
        )
        assert called.status_code in (401, 403, 404), called.text
    assert owner_id(db) is None


def test_there_is_only_ever_one_setup_row(db):
    second = db.insert("platform_setup", {"singleton": False})
    assert second.status_code in (400, 409), second.text
    duplicate = db.insert("platform_setup", {"singleton": True})
    assert duplicate.status_code == 409, duplicate.text


@pytest.fixture
def owner_only(settings):
    """A stand-in for a future Administration endpoint, with real sign-in."""
    guarded = FastAPI()

    @guarded.get(f"{API}/platform/admin-thing")
    def thing(user: PlatformOwner):
        return {"id": user.id}

    return TestClient(guarded)


def test_workspace_owners_and_members_get_403_on_platform_endpoints(team, person, owner_only, code):
    platform_owner = person("Root")
    assert claim(platform_owner, code).status_code == 200
    for someone in (team.admin, team.member):
        response = owner_only.get(
            f"{API}/platform/admin-thing", headers={"Authorization": f"Bearer {someone.token}"}
        )
        assert response.status_code == 403, someone.name
    allowed = owner_only.get(
        f"{API}/platform/admin-thing", headers={"Authorization": f"Bearer {platform_owner.token}"}
    )
    assert allowed.json() == {"id": platform_owner.id}


def test_the_platform_owner_cannot_read_other_workspaces(team, person, code):
    team.admin.policy(team.workspace, name="Private policy")
    platform_owner = person("Root")
    assert claim(platform_owner, code).status_code == 200

    assert platform_owner.get("/policies", team.workspace).status_code in (403, 404)
    assert platform_owner.members("list-members", team.workspace).status_code in (403, 404)
    assert platform_owner.rest.select("policies", workspace_id=team.workspace) == []
    assert platform_owner.rest.select("workspace_memberships", workspace_id=team.workspace) == []


def test_the_reset_command_removes_the_owner_and_keeps_workspaces(team, person, db, code, capsys):
    team.admin.policy(team.workspace, name="Kept policy")
    before = db.select("workspace_memberships", workspace_id=team.workspace)
    platform_owner = person("Root")
    assert claim(platform_owner, code).status_code == 200

    assert platform_cli.main(["reset-owner", "--yes"]) == 0

    assert owner_id(db) is None
    new_code = capsys.readouterr().out.split("Setup code:")[1].split()[0]
    assert new_code != code
    assert claim(platform_owner, code).status_code == 400
    assert claim(team.admin, new_code).status_code == 200
    assert db.select("workspace_memberships", workspace_id=team.workspace) == before
    assert [row["name"] for row in db.select("policies", workspace_id=team.workspace)] == [
        "Kept policy"
    ]
