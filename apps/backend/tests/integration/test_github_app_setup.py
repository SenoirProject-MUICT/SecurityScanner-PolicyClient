"""Creating the GitHub App from inside the app (App-manifest flow): the real API and database, GitHub faked.

The stored App is one row for the whole database, so these tests share a worker (xdist_group) and clear it.
"""

import json
import uuid
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from policydesk_api.integrations.github import get_github_app
from policydesk_api.services import platform_setup
from tests.conftest import clear_caches
from tests.support.keys import app_key

pytestmark = [
    pytest.mark.stored_app,
    pytest.mark.platform_row,
    pytest.mark.xdist_group("github-app-row"),
]

APP_ENV = ("ID", "SLUG", "CLIENT_ID", "CLIENT_SECRET", "PRIVATE_KEY", "WEBHOOK_SECRET")


@pytest.fixture
def blank(github, db, monkeypatch):
    """No GitHub App anywhere yet: not in the settings, not in the database."""
    for name in APP_ENV:
        monkeypatch.delenv(f"POLICYDESK_GITHUB_APP_{name}", raising=False)
    monkeypatch.delenv("POLICYDESK_GITHUB_WEBHOOK_SECRET", raising=False)
    db.delete("github_app_credentials", singleton="true")
    clear_caches()
    get_github_app().http = httpx.Client(transport=github.transport())
    yield github
    db.delete("github_app_credentials", singleton="true")


def make_platform_owner(someone) -> None:
    issued = platform_setup.issue_code(reset_owner=True)
    assert someone.post("/setup/claim", json={"code": issued}).status_code == 200


@pytest.fixture
def team(team):
    """The workspace owner is also the platform owner, who alone may create the server's first App."""
    make_platform_owner(team.admin)
    return team


def stored_rows(db) -> list[dict]:
    # The table has no id column to order by, which is what Rest.select does.
    response = db.http.get("github_app_credentials", params={"select": "*"})
    assert response.is_success, response.text
    return response.json()


def start(person, workspace, **body):
    return person.post("/integrations/github/app/manifest", json={"workspaceId": workspace, **body})


def land(api, state: str, code: str):
    return api.get(
        "/api/v1/integrations/github/app/callback",
        params={"code": code, "state": state},
        follow_redirects=False,
    )


def reason(response) -> str:
    assert response.status_code == 302
    query = parse_qs(urlsplit(response.headers["location"]).query)
    assert query["github_app"] == ["error"]
    return query["reason"][0]


def test_an_owner_connects_github_without_a_script(team, blank, api, db, anon):
    code = f"code-{uuid.uuid4().hex}"
    started = start(team.admin, team.workspace)
    assert started.status_code == 200, started.text
    body = started.json()
    assert body["postUrl"].startswith("https://github.com/settings/apps/new?state=")
    blank.create_manifest_app(code, slug="policy-desk-it")

    landed = land(api, body["state"], code)

    assert landed.status_code == 302
    assert landed.headers["location"].startswith(
        "https://github.com/apps/policy-desk-it/installations/new?state="
    )
    row = stored_rows(db)[0]
    assert (row["slug"], row["workspace_id"], row["connected_by"]) == (
        "policy-desk-it",
        team.workspace,
        team.admin.id,
    )
    stored = json.dumps(row)
    for plain in (f"client-secret-{code}", f"webhook-secret-{code}", app_key()[0].splitlines()[1]):
        assert plain not in stored
    status = team.admin.get("/integrations/github/app/status", team.workspace)
    assert status.status_code == 200
    assert status.json()["source"] == "in_app" and status.json()["appSlug"] == "policy-desk-it"
    assert status.json()["canManage"] is True
    everything = status.text + started.text + landed.headers["location"]
    for plain in (f"client-secret-{code}", f"webhook-secret-{code}", "PRIVATE KEY"):
        assert plain not in everything
    # Nobody but the service role can read the table, whatever token they hold.
    assert anon.http.get("github_app_credentials", params={"select": "*"}).status_code in (
        401,
        403,
        404,
    )
    assert team.admin.rest.http.get(
        "github_app_credentials", params={"select": "*"}
    ).status_code in (
        401,
        403,
        404,
    )


def test_a_reviewer_and_a_stranger_cannot_start(team, blank, person):
    stranger = person("Stranger")
    stranger.new_workspace()  # owns a workspace, but not this one

    assert start(team.member, team.workspace).status_code == 403
    assert start(stranger, team.workspace).status_code == 403
    assert start(team.admin, team.workspace, target="organization").status_code == 422


def test_only_the_platform_owner_creates_the_first_app(team, blank, api, person, db):
    state = start(team.admin, team.workspace).json()["state"]
    make_platform_owner(person("Root"))  # the role moves while the owner is on GitHub
    code = f"code-{uuid.uuid4().hex}"
    blank.create_manifest_app(code)

    refused = start(team.admin, team.workspace)

    assert refused.status_code == 403
    assert "platform owner" in refused.json()["detail"]
    assert reason(land(api, state, code)) == "not_admin"
    assert stored_rows(db) == []
    status = team.admin.get("/integrations/github/app/status", team.workspace)
    assert status.json()["canManage"] is False


def test_a_link_works_once_and_only_in_its_own_workspace(team, blank, api, person, db):
    code = f"code-{uuid.uuid4().hex}"
    state = start(team.admin, team.workspace).json()["state"]
    blank.create_manifest_app(code)

    assert land(api, state, code).headers["location"].startswith("https://github.com/apps/")
    replay = land(api, state, code)

    assert reason(replay) == "invalid_state"
    assert len(stored_rows(db)) == 1


def test_a_link_cannot_be_pointed_at_someone_elses_workspace(team, blank, api, person, db):
    attacker = person("Attacker")
    own = attacker.new_workspace()
    make_platform_owner(attacker)
    state = start(attacker, own).json()["state"]
    payload, _, signature = state.partition(".")
    import base64

    data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    data["w"] = team.workspace
    forged = (
        base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=") + "." + signature
    )
    code = f"code-{uuid.uuid4().hex}"
    blank.create_manifest_app(code)

    assert reason(land(api, forged, code)) == "invalid_state"
    assert stored_rows(db) == []


def test_connecting_again_needs_confirmation_and_the_connecting_workspace(
    team, blank, api, person, db
):
    code = f"code-{uuid.uuid4().hex}"
    blank.create_manifest_app(code)
    land(api, start(team.admin, team.workspace).json()["state"], code)

    assert start(team.admin, team.workspace).status_code == 409
    assert start(team.admin, team.workspace, confirmReplace=True).status_code == 200
    # An owner of some other workspace who is a reviewer here may not take the shared app over.
    other = person("Other")
    other.new_workspace()
    team.admin.members("set-role", team.workspace, userId=other.id, role="reviewer")
    assert start(other, team.workspace, confirmReplace=True).status_code in (403, 409)


def test_a_github_failure_stores_nothing(team, blank, api, db):
    state = start(team.admin, team.workspace).json()["state"]

    assert reason(land(api, state, "never-issued")) == "github_error"
    assert stored_rows(db) == []
