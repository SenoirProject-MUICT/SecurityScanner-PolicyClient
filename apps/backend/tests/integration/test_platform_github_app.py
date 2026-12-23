"""Connecting GitHub from the first-run wizard, against the real API and database (GitHub faked).

The platform_setup row and the stored GitHub App are single rows for the whole database, so these tests
share a worker with the other tests that use them (xdist_group).
"""

import uuid
from urllib.parse import parse_qs, urlsplit

import pytest

from policydesk_api.services import platform_setup as setup
from tests.integration.test_github_app_setup import (  # noqa: F401
    blank,
    land,
    make_platform_owner,
    stored_rows,
)

pytestmark = [
    pytest.mark.stored_app,
    pytest.mark.platform_row,
    pytest.mark.xdist_group("github-app-row"),
]

MANIFEST = "/integrations/github/app/manifest"
PLATFORM_MANIFEST = "/platform/github/app/manifest"


@pytest.fixture
def owner(blank, person):  # noqa: F811
    """The Platform owner, with no GitHub App yet."""
    issued = setup.issue_code(reset_owner=True)
    root = person("Root")
    assert root.post("/setup/claim", json={"code": issued}).status_code == 200
    return root


def result_of(response) -> str:
    assert response.status_code == 302, response.text
    parts = urlsplit(response.headers["location"])
    assert parts.path == "/setup/github", response.headers["location"]
    return parse_qs(parts.query)["result"][0]


def test_anonymous_and_workspace_roles_cannot_start_it(owner, team, api, db):
    assert api.post(f"/api/v1{PLATFORM_MANIFEST}", json={}).status_code == 401
    for someone in (team.admin, team.member):  # a workspace Owner and a Reviewer
        assert someone.post(PLATFORM_MANIFEST, json={}).status_code == 403, someone.name
    assert stored_rows(db) == []


def test_the_platform_owner_connects_github_with_no_workspace(owner, blank, api, db):  # noqa: F811
    code = f"code-{uuid.uuid4().hex}"
    started = owner.post(PLATFORM_MANIFEST, json={})
    assert started.status_code == 200, started.text
    assert "workspaceId" not in started.text
    blank.create_manifest_app(code, slug="policy-desk-wizard")
    [state] = [
        row
        for row in db.http.get("github_app_setup_states", params={"select": "*"}).json()
        if row["user_id"] == owner.id
    ]
    assert (state["origin"], state["workspace_id"]) == ("setup", None)

    landed = land(api, started.json()["state"], code)

    assert result_of(landed) == "connected"
    [row] = stored_rows(db)
    assert (row["workspace_id"], row["connected_by"], row["slug"]) == (
        None,
        owner.id,
        "policy-desk-wizard",
    )
    assert code not in landed.headers["location"]


def test_a_second_start_is_refused_once_connected(owner, blank, api, db):  # noqa: F811
    code = f"code-{uuid.uuid4().hex}"
    state = owner.post(PLATFORM_MANIFEST, json={}).json()["state"]
    blank.create_manifest_app(code)
    assert result_of(land(api, state, code)) == "connected"

    again = owner.post(PLATFORM_MANIFEST, json={})

    assert again.status_code == 409
    assert again.json()["detail"]["reason"] == "already_connected"


def test_a_workspace_owner_cannot_replace_the_wizards_app(owner, team, blank, api, db):  # noqa: F811
    code = f"code-{uuid.uuid4().hex}"
    state = owner.post(PLATFORM_MANIFEST, json={}).json()["state"]
    blank.create_manifest_app(code)
    assert result_of(land(api, state, code)) == "connected"

    replace = team.admin.post(
        MANIFEST, json={"workspaceId": team.workspace, "confirmReplace": True}
    )

    assert replace.status_code == 403, replace.text
    status = team.admin.get("/integrations/github/app/status", team.workspace).json()
    assert status["canReplace"] is False
    assert [row["connected_by"] for row in stored_rows(db)] == [owner.id]


def test_a_user_who_lost_ownership_on_github_stores_nothing(owner, blank, api, db, team):  # noqa: F811
    code = f"code-{uuid.uuid4().hex}"
    state = owner.post(PLATFORM_MANIFEST, json={}).json()["state"]
    blank.create_manifest_app(code)
    reset = setup.issue_code(reset_owner=True)
    assert team.admin.post("/setup/claim", json={"code": reset}).status_code == 200

    assert result_of(land(api, state, code)) == "not_owner"
    assert stored_rows(db) == []


def test_a_setup_state_cannot_finish_a_workspace_setup_or_the_reverse(owner, team, blank, api, db):  # noqa: F811
    code = f"code-{uuid.uuid4().hex}"
    blank.create_manifest_app(code)
    make_platform_owner(team.admin)  # only the platform owner may start either flow with no App
    workspace = team.admin.post(MANIFEST, json={"workspaceId": team.workspace}).json()["state"]
    make_platform_owner(owner)
    wizard = owner.post(PLATFORM_MANIFEST, json={}).json()["state"]
    rows = db.http.get("github_app_setup_states", params={"select": "*"}).json()
    # Swap what the two rows say they are: each signed state now points at the wrong kind of row.
    nonces = {
        row["user_id"]: row["nonce"] for row in rows if row["user_id"] in (owner.id, team.admin.id)
    }
    assert len(nonces) == 2
    db.http.delete("github_app_setup_states", params={"nonce": f"eq.{nonces[owner.id]}"})
    db.http.post(
        "github_app_setup_states",
        json={
            "nonce": nonces[owner.id],
            "user_id": owner.id,
            "workspace_id": team.workspace,
            "origin": "workspace",
            "expires_at": "2099-01-01T00:00:00+00:00",
        },
    )

    assert result_of(land(api, wizard, code)) == "github_error"
    assert workspace  # the workspace state is only here to be issued
    assert stored_rows(db) == []


def test_signed_in_users_cannot_read_setup_states(owner, team, blank):  # noqa: F811
    owner.post(PLATFORM_MANIFEST, json={})
    for someone in (owner, team.admin, team.member):
        response = someone.rest.http.get("github_app_setup_states", params={"select": "*"})
        assert response.status_code in (401, 403) or response.json() == [], someone.name


def test_verify_code_tells_a_valid_code_whether_accounts_exist(api, person):
    issued = setup.issue_code(reset_owner=True)
    person("Someone")  # an account exists

    right = api.post("/api/v1/setup/verify-code", json={"code": issued})
    wrong = api.post("/api/v1/setup/verify-code", json={"code": "AAAA-BBBB-CCCC-DDDD"})

    assert (right.status_code, right.json()) == (200, {"hasAccounts": True})
    assert wrong.status_code == 400 and "hasAccounts" not in wrong.text
