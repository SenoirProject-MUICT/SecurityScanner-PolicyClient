"""The role gates (owner, security admin, reviewer) and the walls between workspaces."""

import pytest

NOBODY = "00000000-0000-4000-8000-000000000000"  # fixed: it appears in test ids


def test_requests_without_a_valid_token_are_refused(api):
    assert api.get("/api/v1/policies?workspace_id=x").status_code == 401
    assert (
        api.get(
            "/api/v1/policies?workspace_id=x", headers={"Authorization": "Bearer forged"}
        ).status_code
        == 401
    )


ADMIN_ACTIONS = [
    ("put", "/workspace-settings", {"policyReviewEnabled": False}),
    ("post", "/policies/{policy}/approve", {"note": "", "expectedVersion": 1}),
    ("post", "/policies/{policy}/reject", {"note": "no", "expectedVersion": 1}),
    ("patch", "/policies/{policy}/status", {"status": "inactive"}),
    ("delete", "/policies/{policy}", None),
    ("get", "/integrations/github/install-url", None),
    ("get", "/integrations/github/pending-installations?token=t", None),
    ("post", "/integrations/github/pending-installations", {"token": "t", "installationId": 1}),
    ("post", f"/repository-connections/{NOBODY}/sync", None),
    ("put", f"/repository-connections/{NOBODY}/linked-repositories", {"repositoryIds": []}),
    ("delete", f"/repository-connections/{NOBODY}", None),
]


@pytest.mark.parametrize(
    ("method", "path", "body"),
    ADMIN_ACTIONS,
    ids=[f"{m} {p.split('?')[0]}" for m, p, _ in ADMIN_ACTIONS],
)
def test_a_member_cannot_do_admin_actions(team, method, path, body):
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace)
    url, _, query = path.format(policy=policy["id"]).partition("?")
    params = dict([query.split("=")]) if query else {}

    response = team.member.request(
        method.upper(), url, team.workspace, params=params, **({"json": body} if body else {})
    )

    assert response.status_code == 403, response.text


def test_a_member_cannot_delete_an_approved_policy(team, db):
    active = team.admin.policy(team.workspace, name="Active policy")
    inactive = team.admin.policy(team.workspace, name="Inactive policy")
    team.admin.patch(
        f"/policies/{inactive['id']}/status", team.workspace, json={"status": "inactive"}
    )

    assert team.member.delete(f"/policies/{active['id']}", team.workspace).status_code == 403
    assert team.member.delete(f"/policies/{inactive['id']}", team.workspace).status_code == 403
    assert len(db.select("policies", workspace_id=team.workspace)) == 2


def test_a_reviewer_cannot_create_rename_or_delete_a_label(team, db):
    label = team.admin.post("/labels", team.workspace, json={"name": "Security"}).json()

    assert (
        team.member.patch(
            f"/labels/{label['id']}", team.workspace, json={"name": "Safety"}
        ).status_code
        == 403
    )
    assert team.member.delete(f"/labels/{label['id']}", team.workspace).status_code == 403
    assert team.member.post("/labels", team.workspace, json={"name": "Sneaky"}).status_code == 403
    assert db.select("policy_labels", id=label["id"])[0]["name"] == "Security"


MEMBER_ADMIN_ACTIONS = [
    ("update-workspace", {"name": "Mine now"}),
    ("delete-workspace", {}),
    ("invite", {"email": "x@example.com", "role": "security_admin"}),
    ("set-role", {"memberId": "{member}", "role": "security_admin"}),
    ("set-status", {"memberId": "{admin}", "status": "disabled"}),
    ("remove", {"memberId": "{admin}"}),
    ("create-join-code", {"expiresInDays": 1}),
    ("list-join-codes", {}),
    ("reveal-join-code", {"codeId": NOBODY}),
    ("revoke-join-code", {"codeId": NOBODY}),
]


@pytest.mark.parametrize(
    ("action", "values"), MEMBER_ADMIN_ACTIONS, ids=[a for a, _ in MEMBER_ADMIN_ACTIONS]
)
def test_a_member_cannot_manage_the_workspace(team, db, action, values):
    ids = {
        "{member}": team.admin.membership_in(team.workspace, team.member)["id"],
        "{admin}": team.admin.membership_in(team.workspace, team.admin)["id"],
    }
    before = db.select("workspace_memberships", workspace_id=team.workspace)

    response = team.member.members(
        action, team.workspace, **{key: ids.get(value, value) for key, value in values.items()}
    )

    assert response.status_code == 403, response.text
    assert db.select("workspace_memberships", workspace_id=team.workspace) == before
    assert db.select("workspaces", id=team.workspace)[0]["name"] == "Team"


def test_a_member_can_see_the_team_but_not_manage_it(team):
    response = team.member.members("list-members", team.workspace)

    assert response.json()["canManage"] is False
    assert {row["user_id"] for row in response.json()["members"]} == {team.admin.id, team.member.id}


@pytest.fixture
def stranger(person):
    """A user with a workspace of their own, looking at someone else's."""
    user = person("Stranger")
    user.own = user.new_workspace("Elsewhere")
    return user


@pytest.fixture
def filled(team, github):
    """A workspace with a policy, a label, history, activity and a GitHub connection."""
    team.admin.review(team.workspace, True)
    # Creating the policy records its "added" activity entry server-side.
    team.policy = team.admin.policy(team.workspace, name="Secret policy")
    team.label = team.admin.post("/labels", team.workspace, json={"name": "Secret label"}).json()
    installation = github.install("secret-repo", owned=True)
    github.open_pull(installation, "secret-repo", 1)
    team.connection = team.admin.connect(team.workspace, installation)
    team.request = team.admin.get("/review-requests", team.workspace).json()[0]
    return team


@pytest.mark.parametrize(
    "path",
    [
        "/policies",
        "/policies/activity",
        "/policies/{policy}/history",
        "/labels",
        "/review-requests",
        "/repository-connections",
    ],
)
def test_another_workspaces_lists_are_forbidden(filled, stranger, path):
    url = path.format(policy=filled.policy["id"])
    assert filled.admin.get(url, filled.workspace).json(), "the workspace has data to leak"

    response = stranger.get(url, filled.workspace)

    assert response.status_code == 403


def test_another_workspaces_records_cannot_be_fetched(filled, stranger):
    path = f"/review-requests/{filled.request['id']}"

    # The explicit membership check refuses strangers before the row lookup.
    assert stranger.get(path, filled.workspace).status_code == 403
    # Naming your own workspace does not help either: the record is not there.
    assert stranger.get(path, stranger.own).status_code == 404
    assert stranger.get("/workspace-settings", filled.workspace).status_code == 403
    assert stranger.members("list-members", filled.workspace).status_code == 403


def test_a_stranger_cannot_change_another_workspace(filled, stranger, db):
    before = db.select("policies", workspace_id=filled.workspace)
    body = {"name": "Hijacked", "status": "active", "expectedVersion": 1}

    assert stranger.post("/policies", filled.workspace, json=body).status_code == 403
    assert (
        stranger.put(f"/policies/{filled.policy['id']}", filled.workspace, json=body).status_code
        == 403
    )
    assert (
        stranger.post(
            f"/policies/{filled.policy['id']}/submit", filled.workspace, json={}
        ).status_code
        == 403
    )
    # Through the stranger's own workspace the policy does not exist.
    assert (
        stranger.put(f"/policies/{filled.policy['id']}", stranger.own, json=body).status_code == 404
    )
    assert stranger.delete(f"/policies/{filled.policy['id']}", filled.workspace).status_code == 403
    assert stranger.delete(f"/policies/{filled.policy['id']}", stranger.own).status_code == 404

    assert db.select("policies", workspace_id=filled.workspace) == before


def test_an_admin_cannot_reach_another_workspaces_connection_or_member(filled, stranger, db):
    path = f"/repository-connections/{filled.connection['id']}"
    member = filled.admin.membership_in(filled.workspace, filled.member)

    assert stranger.post(f"{path}/sync", stranger.own).status_code == 404
    assert (
        stranger.put(
            f"{path}/linked-repositories", stranger.own, json={"repositoryIds": []}
        ).status_code
        == 404
    )
    assert stranger.delete(path, stranger.own).status_code == 404
    assert stranger.members("remove", stranger.own, memberId=member["id"]).status_code == 404
    assert db.select("repository_connections", id=filled.connection["id"])
    assert db.select("workspace_memberships", id=member["id"])
