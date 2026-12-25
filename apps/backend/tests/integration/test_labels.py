"""The workspace's label library and how it follows through to policies."""

import uuid


def create(person, workspace, name="Security"):
    return person.post("/labels", workspace, json={"name": name})


def names(person, workspace) -> list[str]:
    return [label["name"] for label in person.get("/labels", workspace).json()]


def test_writers_share_one_label_library(team):
    created = create(team.admin, team.workspace, "  Security  ")

    assert created.status_code == 201
    assert (created.json()["name"], created.json()["createdBy"]) == ("Security", "Admin")
    assert names(team.member, team.workspace) == ["Security"]


def test_a_blank_name_is_refused(team):
    assert create(team.admin, team.workspace, "   ").status_code == 422


def test_a_reviewer_cannot_create_labels(team):
    assert create(team.member, team.workspace, "Sneaky").status_code == 403
    assert names(team.admin, team.workspace) == []


def test_renaming_a_label_renames_it_on_policies(team):
    label = create(team.admin, team.workspace).json()
    create(team.admin, team.workspace, "Privacy")
    policy = team.admin.policy(team.workspace, labels=["Security", "Privacy"])

    assert (
        team.member.patch(
            f"/labels/{label['id']}", team.workspace, json={"name": "Safety"}
        ).status_code
        == 403
    )
    renamed = team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "Safety"})

    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Safety"
    updated_policy = team.member.get("/policies", team.workspace).json()[0]
    assert updated_policy["labels"] == ["Safety", "Privacy"]
    assert updated_policy["status"] == policy["status"]
    assert names(team.member, team.workspace) == ["Privacy", "Safety"]


def test_saving_an_old_form_keeps_a_renamed_label(team):
    label = create(team.admin, team.workspace).json()
    policy = team.admin.policy(team.workspace, labels=["Security"])
    team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "Safety"})
    stale = {
        "name": policy["name"],
        "description": policy["description"],
        "labels": ["Security"],
        "baseLabels": ["Security"],
        "status": "draft",
        "expectedVersion": policy["version"],
    }

    kept = team.admin.put(f"/policies/{policy['id']}", team.workspace, json=stale)
    removed = team.admin.put(
        f"/policies/{policy['id']}", team.workspace, json={**stale, "labels": []}
    )

    assert kept.status_code == 200, kept.text
    assert kept.json()["labels"] == ["Safety"]
    assert removed.status_code == 409
    assert removed.json()["detail"]["reason"] == "label_changed"
    assert team.admin.get("/policies", team.workspace).json()[0]["labels"] == ["Safety"]


def test_a_label_in_use_cannot_be_deleted(team):
    label = create(team.admin, team.workspace).json()
    policy = team.admin.policy(team.workspace, labels=["Security"])

    assert team.member.delete(f"/labels/{label['id']}", team.workspace).status_code == 403
    refused = team.admin.delete(f"/labels/{label['id']}", team.workspace)
    assert (refused.status_code, "1 policy" in refused.json()["detail"]) == (409, True)

    team.admin.delete(f"/policies/{policy['id']}", team.workspace)
    assert team.member.delete(f"/labels/{label['id']}", team.workspace).status_code == 403
    assert team.admin.delete(f"/labels/{label['id']}", team.workspace).status_code == 204
    assert names(team.admin, team.workspace) == []


def test_each_workspace_has_its_own_labels(team):
    other = team.admin.new_workspace("Other")
    create(team.admin, team.workspace)
    label = create(team.admin, other).json()
    team.admin.policy(other, labels=["Security"])
    mine = team.admin.get("/labels", team.workspace).json()[0]

    team.admin.patch(f"/labels/{mine['id']}", team.workspace, json={"name": "Renamed"})

    assert names(team.admin, other) == ["Security"]
    assert team.admin.get("/policies", other).json()[0]["labels"] == ["Security"]
    assert label["workspaceId"] == other


def test_renaming_a_label_to_a_name_already_on_a_policy_deduplicates_labels(team, db):
    label = create(team.admin, team.workspace, "alpha").json()
    team.admin.policy(team.workspace, labels=["alpha", "ghost"])
    path = f"/labels/{label['id']}"
    # Saving the policy gave "ghost" a record, so the name is taken now.
    assert team.admin.patch(path, team.workspace, json={"name": "ghost"}).status_code == 409
    # A policy can still hold a name the library lacks, for example one deleted directly.
    assert db.delete("policy_labels", workspace_id=team.workspace, name="ghost").is_success

    renamed = team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "ghost"})

    assert renamed.status_code == 200
    assert renamed.json()["name"] == "ghost"
    assert team.member.get("/policies", team.workspace).json()[0]["labels"] == ["ghost"]


def test_renaming_a_label_can_change_its_letter_case(team):
    label = create(team.admin, team.workspace, "Security").json()
    team.admin.policy(team.workspace, labels=["Security"])

    renamed = team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "security"})

    assert renamed.status_code == 200
    assert renamed.json()["name"] == "security"
    assert team.member.get("/policies", team.workspace).json()[0]["labels"] == ["security"]


def test_a_duplicate_name_is_a_conflict(team):
    create(team.admin, team.workspace)

    assert create(team.admin, team.workspace, "security").status_code == 409


def test_a_failed_rename_leaves_policies_alone(team):
    label = create(team.admin, team.workspace).json()
    create(team.admin, team.workspace, "Privacy")
    team.admin.policy(team.workspace, labels=["Security"])

    response = team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "privacy"})

    assert response.status_code == 409
    assert team.admin.get("/policies", team.workspace).json()[0]["labels"] == ["Security"]
    assert names(team.admin, team.workspace) == ["Privacy", "Security"]


def test_a_name_the_database_cannot_hold_is_a_validation_error(team):
    assert create(team.admin, team.workspace, "x").status_code == 422
    assert create(team.admin, team.workspace, "x" * 40).status_code == 422

    label = create(team.admin, team.workspace, "keep").json()
    team.admin.policy(team.workspace, labels=["keep"])

    assert (
        team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "x"}).status_code
        == 422
    )
    assert (
        team.admin.patch(
            f"/labels/{label['id']}", team.workspace, json={"name": "x" * 40}
        ).status_code
        == 422
    )
    assert team.admin.get("/policies", team.workspace).json()[0]["labels"] == ["keep"]
    assert names(team.admin, team.workspace) == ["keep"]


def test_changing_a_label_that_is_gone_is_not_found(team):
    path = f"/labels/{uuid.uuid4()}"

    assert team.admin.patch(path, team.workspace, json={"name": "New"}).status_code == 404
    assert team.admin.delete(path, team.workspace).status_code == 404


def test_a_stranger_cannot_create_a_label(team, person):
    response = create(person("Stranger"), team.workspace)

    assert response.status_code == 403
    assert names(team.admin, team.workspace) == []


def listed(person, workspace) -> dict:
    return {label["name"]: label for label in person.get("/labels", workspace).json()}


def test_a_label_keeps_the_colour_and_description_people_give_it(team):
    text = 'ข้อมูลส่วนบุคคล — <b>"it\'s"</b> 100%_\\ 🔒'
    created = team.admin.post(
        "/labels",
        team.workspace,
        json={"name": "Privacy", "color": "grey", "description": f"  {text}  "},
    )
    assert created.status_code == 201, created.text
    assert (created.json()["color"], created.json()["description"]) == ("grey", text)

    path = f"/labels/{created.json()['id']}"
    team.admin.patch(path, team.workspace, json={"name": "Privacy", "color": "rose"})
    stored = listed(team.member, team.workspace)["Privacy"]
    assert (stored["color"], stored["description"]) == ("rose", text)

    cleared = team.admin.patch(path, team.workspace, json={"name": "Data", "description": ""})
    assert (cleared.status_code, cleared.json()["name"]) == (200, "Data")
    assert (cleared.json()["color"], cleared.json()["description"]) == ("rose", "")


def test_a_name_alone_still_works_and_a_rename_keeps_the_colour(team):
    created = create(team.admin, team.workspace, "Security").json()
    assert (created["color"], created["description"]) == ("rose", "")

    renamed = team.admin.patch(f"/labels/{created['id']}", team.workspace, json={"name": "Safety"})
    assert (renamed.json()["color"], renamed.json()["description"]) == ("rose", "")


def test_colour_and_description_have_limits(team):
    for values in [{"color": "sage"}, {"description": "x" * 141}]:
        body = {"name": "Privacy", **values}
        assert team.admin.post("/labels", team.workspace, json=body).status_code == 422
    assert names(team.admin, team.workspace) == []
    longest = {"name": "Privacy", "description": "ก" * 140}
    assert team.admin.post("/labels", team.workspace, json=longest).status_code == 201


def test_only_managers_change_colour_and_description_and_only_in_their_workspace(team):
    label = create(team.admin, team.workspace).json()
    body = {"name": "Security", "color": "grey", "description": "Changed"}
    other = team.admin.new_workspace("Other")

    assert team.member.patch(f"/labels/{label['id']}", team.workspace, json=body).status_code == 403
    assert team.admin.patch(f"/labels/{label['id']}", other, json=body).status_code == 404
    assert listed(team.admin, team.workspace)["Security"]["color"] == "rose"
    assert listed(team.admin, team.workspace)["Security"]["description"] == ""
    assert listed(team.admin, other) == {}


def test_saving_a_policy_adds_the_labels_the_library_does_not_have(team):
    create(team.admin, team.workspace, "GDPR")
    other = team.admin.new_workspace("Other")
    policy = team.admin.policy(team.workspace, labels=["gdpr", "Security"])
    draft = team.admin.policy(team.workspace, name="Draft", status="draft", labels=["Security"])

    stored = listed(team.member, team.workspace)
    assert sorted(stored) == ["GDPR", "Security"]
    assert (stored["Security"]["color"], stored["Security"]["createdBy"]) == ("rose", "Admin")
    assert policy["labels"] == ["gdpr", "Security"]
    assert listed(team.admin, other) == {}

    # Only a policy that is not approved may have its labels replaced without a base, and only
    # with labels the library has.
    create(team.admin, team.workspace, "Privacy")
    updated = team.admin.put(
        f"/policies/{draft['id']}",
        team.workspace,
        json={
            "name": "Draft",
            "status": "draft",
            "labels": ["Security", "Privacy"],
            "expectedVersion": draft["version"],
        },
    )
    assert updated.status_code == 200, updated.text
    assert sorted(listed(team.member, team.workspace)) == ["GDPR", "Privacy", "Security"]


def test_a_save_that_sends_only_label_changes_fills_the_library_too(team, db):
    create(team.admin, team.workspace, "Privacy")
    policy = team.admin.policy(team.workspace, labels=["Security"])
    assert db.delete("policy_labels", workspace_id=team.workspace, name="Security").is_success

    saved = team.admin.put(
        f"/policies/{policy['id']}",
        team.workspace,
        json={
            "name": "Passwords",
            "status": "active",
            "labels": ["Security", "Privacy"],
            "baseLabels": ["Security"],
            "expectedVersion": policy["version"],
        },
    )

    assert saved.status_code == 200, saved.text
    assert saved.json()["labels"] == ["Security", "Privacy"]
    assert sorted(listed(team.member, team.workspace)) == ["Privacy", "Security"]
