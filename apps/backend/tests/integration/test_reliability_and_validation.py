"""Integration coverage for webhook concurrency, pagination, update gates, validation, races, and sync hygiene."""

import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

from tests.conftest import clear_caches
from tests.integration.conftest import send_webhook
from tests.support import github_data as data


def test_failed_webhook_delivery_can_be_redelivered(team, github, api, db):
    installation = github.install("web", owned=True)
    github.open_pull(installation, "web", 1, title="Original")
    team.admin.connect(team.workspace, installation)

    repo = installation["repositories"][0]
    full_name = f"{installation['login']}/web"
    github.pulls[full_name][1]["title"] = "Renamed on GitHub"
    payload = {
        "action": "edited",
        "installation": {"id": installation["id"]},
        "repository": {"id": repo["id"]},
        "pull_request": {"number": 1},
    }
    guid = str(uuid.uuid4())

    github.failing.add(f"/repos/{full_name}/pulls/1")
    first = send_webhook(api, "pull_request", payload, delivery=guid)
    assert first.status_code == 202
    assert db.select("provider_webhook_deliveries", delivery_id=guid)[0]["outcome"] == "failed"

    github.failing.clear()
    retry = send_webhook(api, "pull_request", payload, delivery=guid)
    assert retry.status_code == 202
    assert retry.json()["status"] == "accepted"
    assert db.select("provider_webhook_deliveries", delivery_id=guid)[0]["outcome"] == "processed"
    assert [pr["title"] for pr in team.admin.get("/review-requests", team.workspace).json()] == [
        "Renamed on GitHub"
    ]


def test_concurrent_pull_request_webhooks_do_not_collide(team, github, api, db):
    installation = github.install("web", owned=True)
    github.open_pull(installation, "web", 1, title="Big PR")
    team.admin.connect(team.workspace, installation)

    full_name = f"{installation['login']}/web"
    github.files[full_name, 1] = [data.changed_file(f"src/file_{i}.py") for i in range(300)]
    repo = installation["repositories"][0]
    payload = {
        "action": "synchronize",
        "installation": {"id": installation["id"]},
        "repository": {"id": repo["id"]},
        "pull_request": {"number": 1},
    }

    delivery_ids = [str(uuid.uuid4()) for _ in range(4)]
    with ThreadPoolExecutor(4) as pool:
        responses = list(
            pool.map(
                lambda delivery_id: send_webhook(
                    api, "pull_request", payload, delivery=delivery_id
                ),
                delivery_ids,
            )
        )

    assert all(response.status_code == 202 for response in responses)
    outcomes = [
        db.select("provider_webhook_deliveries", delivery_id=delivery_id)[0]["outcome"]
        for delivery_id in delivery_ids
    ]
    assert outcomes == ["processed"] * 4
    mr = db.select("merge_requests", workspace_id=team.workspace)[0]
    assert len(db.select("merge_request_files", merge_request_id=mr["id"])) == 300


def test_more_than_1000_policies_list_delete_and_rename_cover_all_rows(person, db):
    owner = person("Bulk")
    workspace = owner.new_workspace("Bulk")
    label = owner.post("/labels", workspace, json={"name": "inuse"}).json()

    seed = db.http.post(
        "policies",
        json=[
            {"workspace_id": workspace, "name": f"Policy {i}", "status": "active"}
            for i in range(1005)
        ],
    )
    assert seed.is_success, seed.text
    tagged = db.insert(
        "policies",
        {
            "workspace_id": workspace,
            "name": "Tagged policy",
            "status": "active",
            "labels": ["inuse"],
        },
    ).json()[0]

    listed = owner.get("/policies", workspace)
    assert listed.status_code == 200
    assert len(listed.json()) == 1006

    # Label used only by row #1006 cannot be deleted.
    assert owner.delete(f"/labels/{label['id']}", workspace).status_code == 409

    # Renaming the label updates row #1006 as well.
    renamed = owner.patch(f"/labels/{label['id']}", workspace, json={"name": "renamed"})
    assert renamed.status_code == 200
    assert db.select("policies", id=tagged["id"])[0]["labels"] == ["renamed"]


def test_throwaway_workspace_cannot_bypass_updates_gate(team, monkeypatch, tmp_path):
    monkeypatch.setenv("POLICYDESK_UPDATE_DIR", str(tmp_path / "upd"))
    monkeypatch.setenv("POLICYDESK_UPDATE_CHECK", "false")
    clear_caches()

    assert team.member.get("/updates", team.workspace).status_code == 403
    own_workspace = team.member.new_workspace("Throwaway")
    assert team.member.get("/updates", own_workspace).status_code == 403

    # Only the Platform owner may manage updates: neither the workspace owner nor the old
    # UPDATE_ADMIN_EMAILS list opens the gate any more.
    monkeypatch.setenv("POLICYDESK_UPDATE_ADMIN_EMAILS", f'["{team.admin.email}"]')
    clear_caches()
    assert team.admin.get("/updates", team.workspace).status_code == 403
    assert team.member.get("/updates", own_workspace).status_code == 403


@pytest.mark.parametrize(
    "body",
    [
        {"name": "   "},
        {"name": "ab"},
        {"name": "Bad\x00name"},
        {"name": "Valid name", "labels": [""]},
        {"name": "Valid name", "labels": ["alpha", "ALPHA"]},
        {"name": "Valid name", "labels": ["x" * 33]},
        {"name": "Valid name", "labels": [f"tag-{i}" for i in range(51)]},
        {"name": "Valid name", "effectiveFrom": ""},
        {"name": "Valid name", "effectiveFrom": "tomorrow"},
        {"name": "Valid name", "effectiveFrom": "infinity"},
        {"name": "Valid name", "effectiveFrom": "0000-01-01"},
        {"name": "Valid name", "effectiveFrom": "5874897-12-31"},
        {"name": "Valid name", "effectiveFrom": "2026-05-02", "effectiveUntil": "2026-05-01"},
    ],
)
def test_policy_input_validation_rejects_invalid_values(team, body):
    response = team.member.post("/policies", team.workspace, json={"status": "draft", **body})
    assert response.status_code == 422, response.text


def test_concurrent_join_and_create_workspace_never_return_500(person, db):
    admin = person("RaceAdmin")
    workspace = admin.new_workspace("Race")
    code = admin.join_code(workspace)["code"]

    joiner = person("RaceJoiner")
    with ThreadPoolExecutor(2) as pool:
        join_results = list(pool.map(lambda _: joiner.join(code), range(2)))
    assert sorted(r.status_code for r in join_results) == [200, 409]
    assert len(db.select("workspace_memberships", workspace_id=workspace, user_id=joiner.id)) == 1

    creator = person("RaceCreator")
    with ThreadPoolExecutor(2) as pool:
        create_results = list(
            pool.map(lambda _: creator.members("create-workspace", name="First"), range(2))
        )
    # Both creates may succeed if the second sees the first workspace as the default.
    assert all(response.status_code in {200, 409} for response in create_results)
    created_ids = [
        response.json()["workspace"]["workspaceId"]
        for response in create_results
        if response.status_code == 200
    ]
    assert created_ids
    workspaces = db.select("workspaces", created_by=creator.id)
    assert sorted(row["id"] for row in workspaces) == sorted(created_ids)

    memberships = db.select("workspace_memberships", user_id=creator.id)
    assert sorted(row["workspace_id"] for row in memberships) == sorted(created_ids)
    assert all(row["role"] == "owner" and row["status"] == "active" for row in memberships)
    assert sum(row["is_default"] for row in memberships) == 1

    listed = creator.members("list-workspaces").json()["workspaces"]
    assert sorted(row["workspaceId"] for row in listed) == sorted(created_ids)


def test_nul_bytes_in_pr_body_do_not_abort_repository_sync(team, github):
    installation = github.install("web", owned=True)
    github.open_pull(installation, "web", 1, title="First")
    connection = team.admin.connect(team.workspace, installation)

    github.open_pull(installation, "web", 2, title="Has NUL", body="before\x00after")
    github.open_pull(installation, "web", 3, title="Fine PR")

    synced = team.admin.post(f"/repository-connections/{connection['id']}/sync", team.workspace)
    assert synced.status_code == 200
    titles = {pr["title"] for pr in team.admin.get("/review-requests", team.workspace).json()}
    assert titles == {"First", "Has NUL", "Fine PR"}


def test_moving_repository_between_accounts_cleans_up_stale_pull_requests(person, github, db):
    admin_a = person("OwnerA")
    ws_a = admin_a.new_workspace("Workspace A")
    inst_a = github.install("web", owned=True)
    github.open_pull(inst_a, "web", 1, title="PR-web")
    admin_a.connect(ws_a, inst_a)

    admin_b = person("OwnerB")
    ws_b = admin_b.new_workspace("Workspace B")
    inst_b = github.install("other", owned=True)
    github.open_pull(inst_b, "other", 1, title="PR-other")
    conn_b = admin_b.connect(ws_b, inst_b)

    moved = inst_a["repositories"].pop(0)
    inst_b["repositories"].append(moved)

    synced = admin_b.post(f"/repository-connections/{conn_b['id']}/sync", ws_b)
    assert synced.status_code == 200
    assert admin_a.get("/review-requests", ws_a).json() == []
    assert db.select("merge_requests", workspace_id=ws_a) == []


def test_disabled_member_gets_403_on_lists_and_missing_policy_delete_returns_404(team):
    policy = team.admin.policy(team.workspace, name="Protected")
    membership = team.admin.membership_in(team.workspace, team.member)
    team.admin.members("set-status", team.workspace, memberId=membership["id"], status="disabled")

    for path in ("/policies", "/labels", "/review-requests", "/repository-connections"):
        assert team.member.get(path, team.workspace).status_code == 403
    assert team.member.delete(f"/policies/{policy['id']}", team.workspace).status_code == 403
    assert team.admin.delete(f"/policies/{uuid.uuid4()}", team.workspace).status_code == 404
