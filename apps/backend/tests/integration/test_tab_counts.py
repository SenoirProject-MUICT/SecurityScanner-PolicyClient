"""The counts on the Merged and Done tabs: true totals, and only for the caller's workspace."""

from tests.integration.test_scan_reviews import queue, success  # noqa: F401
from tests.integration.test_scan_tables_migration import scanner_workspace  # noqa: F401


def test_merged_count_is_the_total_of_one_connections_linked_repositories(team, person, github, db):
    def merged_pulls(admin, workspace, repo: str, numbers: range) -> str:
        installation = github.install(repo, owned=True)
        for number in numbers:
            github.open_pull(installation, repo, number, title=f"{repo} {number}")
        if admin.connections(workspace):
            # A second account can no longer be added, but workspaces that already hold two keep them. Seed
            # this account's row under an older installation, so that connecting it is a reconnect.
            added = db.insert(
                "repository_connections",
                {
                    "workspace_id": workspace,
                    "provider": "github",
                    "installation_id": installation["id"] + 10**12,
                    "account_login": installation["login"],
                    "account_type": "Organization",
                },
            )
            assert added.is_success, added.text
        admin.connect(workspace, installation)
        (connection,) = [
            row
            for row in admin.connections(workspace)
            if any(found["name"] == repo for found in row["repositories"])
        ]
        synced = admin.post(f"/repository-connections/{connection['id']}/sync", workspace)
        assert synced.status_code == 200, synced.text
        assert db.update("merge_requests", {"state": "merged"}, workspace_id=workspace).is_success
        return connection["id"]

    web = merged_pulls(team.admin, team.workspace, "web", range(1, 4))
    docs = merged_pulls(team.admin, team.workspace, "docs", range(1, 2))
    other = person("Other")
    other_workspace = other.new_workspace("Other")
    api = merged_pulls(other, other_workspace, "api", range(1, 3))

    def count(user, workspace, connection):
        return user.get("/review-requests/counts", workspace, params={"connection_id": connection})

    assert success(count(team.admin, team.workspace, web)) == {"merged": 3}
    assert success(count(team.member, team.workspace, docs)) == {"merged": 1}
    assert success(count(other, other_workspace, api)) == {"merged": 2}
    # Another workspace's connection counts nothing here, and its members cannot ask.
    assert success(count(team.admin, team.workspace, api)) == {"merged": 0}
    assert count(other, team.workspace, web).status_code == 403


def test_completed_review_count_is_the_workspace_total(db, request):
    owner, reviewer, admin, outsider, workspace, scan = request.getfixturevalue("queue")
    path = f"/workspaces/{workspace}/scan-reviews/counts"
    assert success(owner.get(path)) == {"completed": 0}

    scan(1, pr=1)
    scan(2, pr=2)
    (second, first) = success(owner.get(f"/workspaces/{workspace}/scan-reviews"))
    decision = {
        "decision": "safe",
        "severity": "low",
        "reason": "Checked",
        "revision": 0,
        "scan_run_id": first["scan_run_id"],
    }
    success(
        admin.put(f"/workspaces/{workspace}/scan-reviews/{first['id']}/decision", json=decision)
    )

    assert success(owner.get(path)) == {"completed": 1}
    assert success(admin.get(path)) == {"completed": 1}
    assert reviewer.get(path).status_code == 403
    assert outsider.get(path).status_code == 403
    outsider_workspace = outsider.new_workspace("Elsewhere")
    assert success(outsider.get(f"/workspaces/{outsider_workspace}/scan-reviews/counts")) == {
        "completed": 0
    }
