"""What holding a user token (and the public anon key) allows when the API is bypassed.

The API is meant to be the only writer for anything with rules attached. These tests talk to
PostgREST directly.
"""

import uuid

import pytest


def refused(response) -> bool:
    return response.status_code in (401, 403)


def changed_nothing(response) -> bool:
    """Row level security hides rows from writes, which PostgREST reports as an empty success."""
    return refused(response) or (response.is_success and response.json() == [])


@pytest.fixture
def setup(team, github):
    team.admin.review(team.workspace, True)
    team.pending = team.member.policy(team.workspace, name="Waiting")
    installation = github.install("web-app")
    github.open_pull(installation, "web-app", 1)
    team.connection = team.admin.connect(team.workspace, installation)
    team.admin.join_code(team.workspace)
    return team


@pytest.mark.parametrize("who", ["member", "admin"])
def test_nobody_can_activate_a_policy_directly(setup, db, who):
    token_holder = getattr(setup, who)

    response = token_holder.rest.update("policies", {"status": "active"}, id=setup.pending["id"])

    assert refused(response), response.text
    assert db.select("policies", id=setup.pending["id"])[0]["status"] == "pending"


def test_a_member_cannot_insert_an_active_policy(setup, db):
    response = setup.member.rest.insert(
        "policies",
        {
            "workspace_id": setup.workspace,
            "owner_id": setup.member.id,
            "name": "Sneaky",
            "status": "active",
        },
    )

    assert refused(response), response.text
    assert len(db.select("policies", workspace_id=setup.workspace)) == 1


@pytest.mark.parametrize("who", ["member", "admin"])
def test_nobody_can_delete_a_policy_directly(setup, db, who):
    setup.admin.post(f"/policies/{setup.pending['id']}/approve", setup.workspace, json={})
    token_holder = getattr(setup, who)

    response = token_holder.rest.delete("policies", id=setup.pending["id"])

    assert refused(response), response.text
    assert db.select("policies", id=setup.pending["id"])


def test_a_member_cannot_turn_review_off_directly(setup, db):
    assert refused(
        setup.member.rest.update("workspaces", {"policy_review_enabled": False}, id=setup.workspace)
    )
    assert refused(
        setup.member.rest.rpc(
            "set_workspace_policy_review",
            {
                "p_workspace_id": setup.workspace,
                "p_enabled": False,
                "p_actor_id": setup.admin.id,
                "p_actor_name": "Admin",
            },
        )
    )
    assert db.select("workspaces", id=setup.workspace)[0]["policy_review_enabled"] is True


def test_a_member_cannot_promote_themselves_or_remove_the_admin(setup, db):
    before = db.select("workspace_memberships", workspace_id=setup.workspace)

    assert changed_nothing(
        setup.member.rest.update(
            "workspace_memberships", {"role": "admin"}, user_id=setup.member.id
        )
    )
    assert changed_nothing(
        setup.member.rest.delete("workspace_memberships", user_id=setup.admin.id)
    )

    assert db.select("workspace_memberships", workspace_id=setup.workspace) == before


def test_nobody_can_add_themselves_to_a_workspace(setup, person, db):
    outsider = person("Outsider")

    response = outsider.rest.insert(
        "workspace_memberships",
        {"workspace_id": setup.workspace, "user_id": outsider.id, "role": "admin"},
    )

    assert refused(response), response.text
    assert len(db.select("workspace_memberships", workspace_id=setup.workspace)) == 2


@pytest.mark.parametrize("table", ["workspace_join_codes", "provider_webhook_deliveries"])
def test_server_only_tables_cannot_be_read(setup, table):
    assert refused(setup.admin.rest.http.get(table))


def test_approval_history_cannot_be_forged_or_erased(setup, db):
    event = {
        "workspace_id": setup.workspace,
        "policy_id": setup.pending["id"],
        "policy_name": "Waiting",
        "policy_version": 1,
        "action": "approved",
    }
    before = db.select("policy_approval_events", workspace_id=setup.workspace)

    assert refused(setup.member.rest.insert("policy_approval_events", event))
    assert refused(
        setup.admin.rest.update(
            "policy_approval_events", {"action": "approved"}, workspace_id=setup.workspace
        )
    )
    assert refused(setup.admin.rest.delete("policy_approval_events", workspace_id=setup.workspace))

    assert db.select("policy_approval_events", workspace_id=setup.workspace) == before


@pytest.mark.parametrize(
    "table", ["repository_connections", "repositories", "merge_requests", "merge_request_files"]
)
def test_imported_github_data_is_read_only(setup, db, table):
    before = db.select(table, workspace_id=setup.workspace)
    assert before and setup.member.rest.select(table, workspace_id=setup.workspace)

    assert refused(setup.admin.rest.insert(table, {"workspace_id": setup.workspace}))
    assert refused(
        setup.admin.rest.update(
            table, {"workspace_id": setup.workspace}, workspace_id=setup.workspace
        )
    )
    assert refused(setup.admin.rest.delete(table, workspace_id=setup.workspace))

    assert db.select(table, workspace_id=setup.workspace) == before


TABLES = [
    "workspaces",
    "workspace_memberships",
    "policies",
    "policy_labels",
    "policy_activity",
    "policy_approval_events",
    "repository_connections",
    "repositories",
    "merge_requests",
    "merge_request_files",
]


@pytest.mark.parametrize("table", TABLES)
def test_row_level_security_isolates_workspaces(setup, person, anon, db, table):
    column = "id" if table == "workspaces" else "workspace_id"
    setup.admin.post("/labels", setup.workspace, json={"name": "Label"})
    setup.admin.post(
        "/policies/activity",
        setup.workspace,
        json={"policyId": setup.pending["id"], "policyName": "Waiting", "activityType": "added"},
    )
    assert db.select(table, **{column: setup.workspace}), "there is something to hide"
    outsider = person("Outsider")
    outsider.new_workspace("Elsewhere")

    assert outsider.rest.select(table, **{column: setup.workspace}) == []
    response = anon.http.get(table, params={column: f"eq.{setup.workspace}"})
    assert refused(response) or response.json() == []


def test_membership_write_grants_are_revoked_from_client_roles(team, db):
    """DB-04: RLS default-deny already blocks these; the grants must be gone too,
    so a future permissive write policy cannot reopen the table, and TRUNCATE
    (which RLS never covers) stays out of client roles' reach."""
    before = db.select("workspace_memberships", workspace_id=team.workspace)

    insert = team.member.rest.insert(
        "workspace_memberships",
        {
            "workspace_id": team.workspace,
            "user_id": team.member.id,
            "role": "admin",
            "status": "active",
        },
    )
    update = team.member.rest.update(
        "workspace_memberships", {"role": "admin"}, user_id=team.member.id
    )
    delete = team.member.rest.delete("workspace_memberships", user_id=team.member.id)

    for response in (insert, update, delete):
        assert response.status_code == 403, response.text
        assert "permission denied for table workspace_memberships" in response.text

    assert db.select("workspace_memberships", workspace_id=team.workspace) == before


def test_a_stranger_cannot_write_into_a_workspace(setup, person, db):
    outsider = person("Outsider")

    assert refused(
        outsider.rest.insert(
            "policy_labels",
            {"workspace_id": setup.workspace, "owner_id": outsider.id, "name": "Graffiti"},
        )
    )
    assert refused(
        outsider.rest.insert(
            "policy_activity",
            {
                "workspace_id": setup.workspace,
                "owner_id": outsider.id,
                "policy_id": str(uuid.uuid4()),
                "policy_name": "x",
                "activity_type": "added",
            },
        )
    )
    assert changed_nothing(outsider.rest.delete("policies", id=setup.pending["id"]))
    assert db.select("policies", id=setup.pending["id"])


def test_a_disabled_member_loses_database_access_at_once(setup):
    membership = setup.admin.membership_in(setup.workspace, setup.member)
    assert setup.member.rest.select("policies", workspace_id=setup.workspace)

    setup.admin.members("set-status", setup.workspace, memberId=membership["id"], status="disabled")

    assert setup.member.rest.select("policies", workspace_id=setup.workspace) == []
    assert setup.member.rest.select("merge_requests", workspace_id=setup.workspace) == []
    assert setup.member.get("/workspace-settings", setup.workspace).status_code == 403


def test_even_the_service_role_cannot_leave_a_pending_policy_while_review_is_off(team, db):
    policy = team.member.policy(team.workspace)

    response = db.update("policies", {"status": "pending"}, id=policy["id"])

    assert response.status_code == 400
    assert "review is turned off" in response.text


def test_a_label_in_use_cannot_be_deleted_directly(team, db):
    label = team.admin.post("/labels", team.workspace, json={"name": "Security"}).json()
    team.admin.policy(team.workspace, labels=["Security"])
    assert team.admin.delete(f"/labels/{label['id']}", team.workspace).status_code == 409

    response = team.member.rest.delete("policy_labels", id=label["id"])

    assert refused(response), response.text
    assert db.select("policy_labels", id=label["id"]), "the API's in-use rule was bypassed"


def test_direct_writes_to_policy_labels_are_refused(team, db):
    label = team.admin.post("/labels", team.workspace, json={"name": "Security"}).json()
    before = db.select("policy_labels", workspace_id=team.workspace)

    assert refused(
        team.member.rest.insert(
            "policy_labels",
            {
                "workspace_id": team.workspace,
                "owner_id": team.member.id,
                "created_by": "Admin",
                "name": "Direct",
            },
        )
    )
    assert refused(team.member.rest.update("policy_labels", {"name": "Renamed"}, id=label["id"]))
    assert refused(
        team.member.rest.rpc(
            "rename_policy_label",
            {
                "p_workspace_id": team.workspace,
                "p_label_id": label["id"],
                "p_new_name": "Renamed",
            },
        )
    )
    assert db.select("policy_labels", workspace_id=team.workspace) == before


def test_direct_writes_to_policy_activity_are_refused(team, db):
    policy = team.admin.policy(team.workspace, name="Tracked")
    assert (
        team.admin.post(
            "/policies/activity",
            team.workspace,
            json={"policyId": policy["id"], "policyName": policy["name"], "activityType": "added"},
        ).status_code
        == 204
    )
    before = db.select("policy_activity", workspace_id=team.workspace)

    assert refused(
        team.member.rest.insert(
            "policy_activity",
            {
                "workspace_id": team.workspace,
                "owner_id": team.member.id,
                "policy_id": policy["id"],
                "policy_name": "Forged",
                "activity_type": "removed",
                "occurred_at": "2001-01-01T00:00:00Z",
            },
        )
    )
    assert refused(
        team.member.rest.update(
            "policy_activity", {"policy_name": "Edited"}, workspace_id=team.workspace
        )
    )
    assert refused(team.member.rest.delete("policy_activity", workspace_id=team.workspace))
    assert db.select("policy_activity", workspace_id=team.workspace) == before
