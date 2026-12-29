"""What GitHub connections, repositories, scanner settings, history deletion and the GitHub App write
to the workspace audit log: every real route and webhook, nothing for a no-op, and no change without
its entry. GitHub is the fake throughout."""

# Imported fixtures are used as arguments, which reads as a redefinition.
# ruff: noqa: F811

import json
import uuid
from pathlib import Path

import httpx
import pytest

from policydesk_api.core import audit_actor
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import github_app_credentials
from tests.integration.conftest import github_returns, send_webhook
from tests.integration.test_audit_log import TABLE, entries, psql, sql
from tests.integration.test_delete_history import delete_history
from tests.integration.test_disconnected_repositories import (
    disconnect,
    reinstall,
    world,  # noqa: F401
)
from tests.integration.test_github_app_setup import blank, land, make_platform_owner, start  # noqa: F401
from tests.integration.test_github_connect import connected, installation  # noqa: F401
from tests.support.audit_capture import added, brief, mark, one, refused, refusing
from tests.support.audit_schema import capture_problems
from tests.support.keys import app_key

# --- Every workspace table is captured, or says why not ------------------------------------

# The events each table's capture triggers must fire on.
CAPTURED = {
    "announcements": {"insert", "update", "delete"},
    "api_keys": {"insert", "update", "delete"},
    "github_app_credentials": {"insert", "update"},
    "notification_channels": {"insert", "update", "delete"},
    "policies": {"insert", "update", "delete"},
    "policy_labels": {"insert", "update", "delete"},
    "repositories": {"insert", "update", "delete"},
    "repository_connections": {"insert", "update", "delete"},
    "repository_history_deletions": {"insert"},
    "repository_scanner_settings": {"insert", "update", "delete"},
    "scan_review_events": {"insert"},
    "scan_review_settings": {"insert", "update", "delete"},
    "scan_risk_types": {"insert", "update"},
    "training_downloads": {"insert"},
    "training_samples": {"update"},
    "training_settings": {"insert", "update", "delete"},
    "users": {"update"},  # auth.users: a member renaming themselves
    "workspace_join_codes": {"insert", "update", "delete"},
    "workspace_memberships": {"insert", "update", "delete"},
    "workspace_notification_rules": {"insert", "update", "delete"},
    "workspaces": {"insert", "update", "delete"},
}
EXEMPT = {
    "github_app_setup_states": "One-time links; creating the App is what is recorded.",
    "merge_request_files": "A mirror of GitHub.",
    "merge_requests": "A mirror of GitHub. Merging, closing and reopening are recorded by the server.",
    "notification_channel_deliveries": "A server-only delivery queue for Slack and Discord messages.",
    "notification_events": "Neutral event records for notifications; the underlying change is what is recorded.",
    "notifications": "Messages to one person.",
    "policy_activity": "The policy history; the change to the policy itself is what is recorded.",
    "policy_approval_events": "The review history; the change to the policy itself is what is recorded.",
    "policy_read_confirmations": "Each row is the lasting record of who read which version; turning the setting on or off on the policy is captured.",
    "policy_read_reminders": "The cooldown timestamp and lock for manual read reminders; policy data and confirmations do not change.",
    "policy_versions": "Snapshots of a policy; the change to the policy itself is what is recorded.",
    "repository_scanner_connection_probes": "A cached connection check and its lock.",
    "repository_scanner_trust_events": "The history of the trust switch, which is captured.",
    "scan_blocked_alert_state": "Server-only marker for the last blocked-PR alert so event retention never repeats it without a pass.",
    "scan_check_deliveries": "A queue for publishing the check on a commit.",
    "scan_pull_authors": "Who GitHub says opened a pull request: a mirror of GitHub.",
    "scan_reconciliation_claims": "Bookkeeping for a background read of GitHub.",
    "scan_reviews": "Recorded from scan_review_events, so only explicit actions count.",
    "scan_risk_catalogues": "A version counter; each risk type added or removed is recorded.",
    "scan_runs": "Scanner results, not something a person changes.",
    "scanner_setup_requests": "Opening the setup pull request is recorded by the server.",
    "training_capture_jobs": "A work queue.",
    "training_retention_changes": "The history of training_settings, which is captured.",
    "training_sample_events": "The history of training_samples, which is captured.",
    "training_sample_files": "Copies made by the background capture.",
    "workspace_audit_log": "The log itself.",
    "workspace_email_invites": "Only the database functions write it, and they record each invite, renewal and cancellation; joining is captured on the membership.",
    "workspace_purge_jobs": "Service-only purge retry queue; workspace.purge_requested and workspace.purged are written explicitly by the lifecycle RPCs.",
}


def test_every_workspace_and_repository_table_is_captured_or_has_a_written_exemption():
    tables = set(
        json.loads(
            sql(
                "select json_agg(distinct c.table_name) from information_schema.columns c "
                "join information_schema.tables t using (table_schema, table_name) "
                "where (c.table_schema = 'public' and (c.column_name in ('workspace_id', 'repository_id') "
                "or c.table_name = 'workspaces') or (c.table_schema, c.table_name) = ('auth', 'users')) "
                "and t.table_type = 'BASE TABLE' and c.table_name !~ '^audit_probe';"
            )
        )
    )
    triggers = json.loads(
        sql(
            "select coalesce(json_agg(json_build_object("
            "'table', c.relname, 'type', t.tgtype, 'enabled', t.tgenabled)), '[]') "
            "from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid "
            "where not t.tgisinternal and (c.relnamespace = 'public'::regnamespace "
            "or t.tgrelid = 'auth.users'::regclass) "
            r"and p.prosrc ~ 'audit_(capture|record)\s*\(' and c.relname !~ '^audit_probe';"
        )
    )

    assert capture_problems(tables, triggers, CAPTURED, set(EXEMPT)) == []


def test_each_workspace_that_already_exists_is_told_when_recording_began(team, person):
    other = person("Other")
    second = other.new_workspace("Second")
    migrations = Path(__file__).parents[2] / "supabase" / "migrations"
    migration = next(migrations.glob("20261231*")).read_text()
    backfill = migration.split("-- Recording begins.")[1]

    # The migration ran on an empty database; run its last part again and put it back.
    result = psql(
        f"begin; {backfill} select coalesce(json_agg(json_build_object("
        "'workspace', workspace_id, 'action', action, 'kind', actor_kind, 'name', actor_name, "
        f"'target', target_id, 'label', target_label, 'details', details)), '[]') from {TABLE} "
        f"where action = 'workspace.audit_started' and workspace_id in ('{team.workspace}', '{second}'); "
        "rollback;"
    )
    assert result.returncode == 0, result.stderr
    rows = json.loads(result.stdout.strip().splitlines()[-1])
    assert sorted((row["workspace"], row["target"], row["label"]) for row in rows) == sorted(
        [(team.workspace, team.workspace, "Team"), (second, second, "Second")]
    )
    assert {(row["kind"], row["name"]) for row in rows} == {("system", "System")}
    assert [row["details"] for row in rows] == [{}, {}]


# --- Connections and the repositories they list ---------------------------------------------


def repositories(connected) -> dict[str, dict]:
    [connection] = connected.admin.connections(connected.workspace)
    return {repo["name"]: repo for repo in connection["repositories"]}


def full(connected, name: str) -> str:
    return f"{connected.installation['login']}/{name}"


def link(connected, *ids: str):
    return connected.admin.put(
        f"/repository-connections/{connected.connection['id']}/linked-repositories",
        connected.workspace,
        json={"repositoryIds": list(ids)},
    )


def sync(connected):
    return connected.admin.post(
        f"/repository-connections/{connected.connection['id']}/sync", connected.workspace
    )


def hook(connected, action: str, event: str = "installation", delivery: str | None = None):
    return send_webhook(
        connected.admin.api,
        event,
        {"action": action, "installation": {"id": connected.installation["id"]}},
        delivery,
    )


def delivery() -> str:
    """GitHub never repeats a delivery ID, and a repeat is ignored."""
    return f"delivery-{uuid.uuid4().hex}"


def test_connecting_records_the_account_who_approved_it_and_each_repository(team, installation):
    since = mark(team.workspace)
    connection = team.admin.connect(team.workspace, installation)

    rows = added(team.workspace, since)
    login = installation["login"]
    assert sorted(brief(rows), key=str) == sorted(
        [
            ("github.connected", login, {"account": login, "approved_by": "ada"}),
            ("github.repository_linked", f"{login}/api", {}),
            ("github.repository_linked", f"{login}/web-app", {}),
        ],
        key=str,
    )
    assert {(row["actor_kind"], row["actor_id"], row["actor_role"]) for row in rows} == {
        ("user", team.admin.id, "owner")
    }
    targets = {row["action"]: (row["target_type"], row["category"]) for row in rows}
    assert targets == {
        "github.connected": ("github_connection", "github"),
        "github.repository_linked": ("repository", "github"),
    }
    assert {row["target_id"] for row in rows} == {
        connection["id"],
        *[repo["id"] for repo in connection["repositories"]],
    }


def test_nothing_is_connected_when_the_entry_cannot_be_written(team, installation, db):
    with refusing(team.workspace, "github.connected"):
        try:
            team.admin.connect(team.workspace, installation)
        except Exception as error:  # the connect flow ends in an error either way
            assert "audit insert refused" in str(error) or isinstance(error, AssertionError)
    assert db.select("repository_connections", workspace_id=team.workspace) == []
    assert db.select("repositories", workspace_id=team.workspace) == []


def test_connecting_the_same_account_again_and_an_unchanged_sync_write_nothing(connected):
    since = mark(connected.workspace)

    back = github_returns(
        connected.admin.api,
        connected.admin.start_connect(connected.workspace),
        connected.installation["id"],
    )
    assert back == {"github": "connected"}
    assert sync(connected).status_code == 200

    assert added(connected.workspace, since) == []


def test_choosing_repositories_records_each_change_once(connected):
    repos = repositories(connected)
    since = mark(connected.workspace)

    assert link(connected, repos["web-app"]["id"]).status_code == 200
    entry = one(added(connected.workspace, since), "github.repository_unlinked")
    assert (entry["target_id"], entry["target_label"], entry["actor_id"]) == (
        repos["api"]["id"],
        full(connected, "api"),
        connected.admin.id,
    )

    since = mark(connected.workspace)
    assert link(connected, repos["web-app"]["id"]).status_code == 200
    assert added(connected.workspace, since) == []

    assert link(connected, repos["web-app"]["id"], repos["api"]["id"]).status_code == 200
    one(added(connected.workspace, since), "github.repository_linked")


def test_a_repository_cannot_be_unlinked_without_its_entry(connected, db):
    repos = repositories(connected)
    with refusing(connected.workspace, "github.repository_unlinked"):
        refused(lambda: link(connected, repos["web-app"]["id"]))
    assert db.select("repositories", id=repos["api"]["id"])[0]["is_linked"] is True


def test_a_repository_the_app_loses_is_unlinked_by_a_sync(connected, github):
    listed = github.installations[connected.installation["id"]]["repositories"]
    repos = repositories(connected)
    listed[:] = [repo for repo in listed if repo["name"] != "api"]
    since = mark(connected.workspace)

    assert sync(connected).status_code == 200

    entry = one(added(connected.workspace, since), "github.repository_unlinked")
    assert (entry["target_id"], entry["actor_id"]) == (repos["api"]["id"], connected.admin.id)
    # The person only pressed Sync: GitHub is what removed it.
    assert entry["details"] == {"reason": "removed_on_github"}


def test_a_repository_the_app_loses_by_webhook_names_github_and_the_delivery(connected, github):
    listed = github.installations[connected.installation["id"]]["repositories"]
    kept = list(listed)
    listed[:] = [repo for repo in listed if repo["name"] != "api"]
    since = mark(connected.workspace)
    first, second = delivery(), delivery()

    assert hook(connected, "removed", "installation_repositories", first).is_success
    entry = one(added(connected.workspace, since), "github.repository_unlinked")
    assert (entry["actor_kind"], entry["actor_name"], entry["actor_id"]) == (
        "webhook",
        "GitHub",
        None,
    )
    assert entry["details"] == {"reason": "removed_on_github", "delivery_id": first}

    listed[:] = kept
    since = mark(connected.workspace)
    assert hook(connected, "added", "installation_repositories", second).is_success
    entry = one(added(connected.workspace, since), "github.repository_linked")
    assert entry["details"] == {"delivery_id": second}


def test_disconnecting_is_one_entry_however_much_it_detaches(connected, db):
    since = mark(connected.workspace)

    response = connected.admin.delete(
        f"/repository-connections/{connected.connection['id']}", connected.workspace
    )
    assert response.status_code == 204, response.text

    entry = one(added(connected.workspace, since), "github.disconnected")
    login = connected.installation["login"]
    assert (entry["target_id"], entry["target_label"], entry["actor_id"]) == (
        connected.connection["id"],
        login,
        connected.admin.id,
    )
    assert entry["details"] == {"account": login, "reason": "disconnected_by_user"}


def test_github_is_not_disconnected_without_its_entry(connected, db):
    with refusing(connected.workspace, "github.disconnected"):
        refused(
            lambda: connected.admin.delete(
                f"/repository-connections/{connected.connection['id']}", connected.workspace
            )
        )
    [connection] = db.select("repository_connections", workspace_id=connected.workspace)
    assert connection["id"] == connected.connection["id"]
    linked = db.select("repositories", workspace_id=connected.workspace)
    assert all(repo["is_linked"] and repo["connection_id"] for repo in linked)


def test_uninstalling_the_app_is_recorded_as_githubs_doing(connected):
    since = mark(connected.workspace)
    gone = delivery()

    assert hook(connected, "deleted", delivery=gone).is_success

    entry = one(added(connected.workspace, since), "github.disconnected")
    assert (entry["actor_kind"], entry["actor_name"]) == ("webhook", "GitHub")
    assert entry["details"] == {
        "account": connected.installation["login"],
        "reason": "app_uninstalled",
        "delivery_id": gone,
    }


def test_suspending_and_unsuspending_are_recorded_once_each(connected, db):
    login = connected.installation["login"]
    since = mark(connected.workspace)
    ids = [delivery() for _ in range(4)]

    for action, sent in zip(("suspend", "suspend", "unsuspend", "unsuspend"), ids, strict=True):
        assert hook(connected, action, delivery=sent).is_success

    rows = added(connected.workspace, since)
    assert brief(rows) == [
        ("github.suspended", login, {"account": login, "delivery_id": ids[0]}),
        ("github.unsuspended", login, {"account": login, "delivery_id": ids[2]}),
    ]
    assert {row["actor_kind"] for row in rows} == {"webhook"}


def test_a_connection_is_not_suspended_without_its_entry(connected, db):
    with refusing(connected.workspace, "github.suspended"):
        hook(connected, "suspend")
    [connection] = db.select("repository_connections", workspace_id=connected.workspace)
    assert connection["status"] == "active"


@pytest.mark.parametrize(
    "extra",
    ["d" * 33, "d" * 500, " b", "<script>", "_y", ".b"],
    ids=["65", "long", "space", "markup", "underscore", "dot"],
)
def test_a_delivery_id_that_is_not_one_is_left_out(connected, extra):
    sent = uuid.uuid4().hex + extra  # 32 characters of a real ID, then what spoils it
    since = mark(connected.workspace)

    assert hook(connected, "suspend", delivery=sent).is_success

    entry = one(added(connected.workspace, since), "github.suspended")
    assert entry["details"] == {"account": connected.installation["login"]}


def test_a_delivery_id_of_64_characters_is_kept(connected):
    sent = uuid.uuid4().hex + "-" + uuid.uuid4().hex[:31]
    since = mark(connected.workspace)

    assert hook(connected, "suspend", delivery=sent).is_success

    entry = one(added(connected.workspace, since), "github.suspended")
    assert entry["details"]["delivery_id"] == sent


def test_a_reinstall_records_both_connections_and_claims_no_reason(world):
    workspace = world.workspace
    old = world.team.connection["id"]
    new = reinstall(world)
    since = mark(workspace)

    connection = world.team.admin.connect(workspace, new)

    rows = added(workspace, since)
    changes = [row for row in rows if row["target_type"] == "github_connection"]
    assert [(row["action"], row["target_id"]) for row in changes] == [
        ("github.connected", connection["id"]),
        ("github.disconnected", old),
    ]
    assert "reason" not in changes[1]["details"]
    # The repositories come back under the new connection; losing the old one is not one entry each.
    assert "github.repository_unlinked" not in [row["action"] for row in rows]


@pytest.mark.parametrize("own", [True, False], ids=["its-own-key", "another-workspaces-key"])
def test_an_api_key_is_named_only_in_its_own_workspace(connected, person, db, own):
    owner, workspace = connected.admin, connected.workspace
    if not own:
        owner = person("Stranger")
        workspace = owner.new_workspace("Elsewhere")
    response = owner.post("/api-keys", workspace, json={"name": "CI"})
    assert response.is_success, response.text
    [key] = db.select("api_keys", workspace_id=workspace)
    repo = repositories(connected)["api"]["id"]
    since = mark(connected.workspace)

    # As a request made with the key would write.
    with audit_actor.actor_scope():
        audit_actor.record_api_key(key["id"])
        repository = get_admin_client().table("repositories")
        repository.update({"is_linked": False}).eq("id", repo).execute()

    entry = one(added(connected.workspace, since), "github.repository_unlinked")
    expected = ("api_key", key["id"], "API key") if own else ("system", None, "System")
    assert (entry["actor_kind"], entry["actor_id"], entry["actor_name"]) == expected


def test_a_repository_moving_to_another_workspace_does_not_name_a_stranger(
    connected, person, github
):
    stranger = person("Stranger")
    other = stranger.new_workspace("Elsewhere")
    theirs = github.install("docs", owned=True)
    stranger.connect(other, theirs)
    moved = repositories(connected)["api"]["id"]
    listed = github.installations[connected.installation["id"]]["repositories"]
    theirs["repositories"].extend([repo for repo in listed if repo["name"] == "api"])
    listed[:] = [repo for repo in listed if repo["name"] != "api"]
    since = mark(connected.workspace)

    [connection] = stranger.connections(other)
    response = stranger.post(f"/repository-connections/{connection['id']}/sync", other)
    assert response.status_code == 200, response.text

    entry = one(added(connected.workspace, since), "github.repository_unlinked")
    assert entry["target_id"] == moved
    assert (entry["actor_kind"], entry["actor_id"], entry["actor_name"]) == (
        "system",
        None,
        "System",
    )
    assert entry["details"] == {"reason": "removed_on_github"}


def test_an_account_deletion_and_a_workspace_deletion_write_nothing_here(connected, db, stack):
    db.update(
        "repository_connections",
        {"connected_by": connected.member.id},
        id=connected.connection["id"],
    )
    db.update(
        "training_settings", {"updated_by": connected.member.id}, workspace_id=connected.workspace
    )
    since = mark(connected.workspace)

    removed = httpx.delete(
        f"{stack.url}/auth/v1/admin/users/{connected.member.id}",
        headers={"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"},
        timeout=20,
    )
    assert removed.is_success, removed.text
    mine = {"github", "scanner", "pull_requests", "reviews", "training"}
    assert [row for row in added_any(connected.workspace, since) if row["category"] in mine] == []

    assert connected.admin.members("delete-workspace", connected.workspace).status_code == 200
    assert [row for row in added_any(connected.workspace, since) if row["category"] in mine] == []


def added_any(workspace: str, since: int) -> list[dict]:
    """Like ``added``, for steps that are not a covered route, where the actor may be unknown."""
    return [row for row in entries(workspace) if row["id"] > since]


# --- Scanner settings ----------------------------------------------------------------------


def save(connected, repo: str, **patch):
    return connected.admin.patch(
        f"/repositories/{repo}/scanner/settings", connected.workspace, json=patch
    )


def test_each_scanner_setting_change_is_recorded_and_a_repeat_is_not(connected):
    repo = repositories(connected)["web-app"]["id"]
    path = ".github/workflows/scan.yml"
    since = mark(connected.workspace)

    assert save(connected, repo, trust_default_branch_only=True).status_code == 200
    assert added(connected.workspace, since) == []

    assert save(connected, repo, trust_default_branch_only=False).status_code == 200
    entry = one(added(connected.workspace, since), "scanner.trust_changed")
    assert entry["details"] == {"before": {"enabled": True}, "after": {"enabled": False}}
    assert (entry["target_type"], entry["target_id"], entry["target_label"], entry["actor_id"]) == (
        "repository",
        repo,
        full(connected, "web-app"),
        connected.admin.id,
    )

    since = mark(connected.workspace)
    assert save(connected, repo, workflow_path_override=path, check_name="scan").status_code == 200
    entry = one(added(connected.workspace, since), "scanner.settings_changed")
    assert entry["details"] == {
        "before": {"workflow_path": None, "check_name": None},
        "after": {"workflow_path": path, "check_name": "scan"},
    }

    since = mark(connected.workspace)
    assert save(connected, repo, workflow_path_override=path, check_name="scan").status_code == 200
    assert added(connected.workspace, since) == []


def test_a_first_save_that_creates_the_settings_row_is_recorded(connected, db):
    repo = repositories(connected)["web-app"]["id"]
    db.delete("repository_scanner_settings", repository_id=repo)
    since = mark(connected.workspace)

    assert save(connected, repo, trust_default_branch_only=False, check_name="x").status_code == 200

    rows = added(connected.workspace, since)
    assert sorted((row["action"], row["details"]["after"]) for row in rows) == [
        ("scanner.settings_changed", {"check_name": "x"}),
        ("scanner.trust_changed", {"enabled": False}),
    ]


def test_scanner_settings_written_directly_are_recorded_too(connected, db):
    repo = repositories(connected)["web-app"]["id"]
    version = db.select("scanner_versions", order="version")[0]["version"]
    db.delete("repository_scanner_settings", repository_id=repo)
    since = mark(connected.workspace)

    response = connected.admin.rest.insert(
        "repository_scanner_settings", {"repository_id": repo, "artifact_name": "other-record"}
    )
    assert response.status_code == 201, response.text
    response = connected.admin.rest.update(
        "repository_scanner_settings", {"scanner_version": version}, repository_id=repo
    )
    assert response.is_success, response.text
    rows = added(connected.workspace, since)
    assert [(row["action"], row["details"], row["actor_id"]) for row in rows] == [
        (
            "scanner.settings_changed",
            {"before": {"artifact_name": None}, "after": {"artifact_name": "other-record"}},
            connected.admin.id,
        ),
        (
            "scanner.settings_changed",
            {"before": {"version": None}, "after": {"version": version}},
            connected.admin.id,
        ),
    ]

    since = mark(connected.workspace)
    response = db.delete("repository_scanner_settings", repository_id=repo)
    assert response.is_success, response.text
    entry = one(added_any(connected.workspace, since), "scanner.settings_changed")
    assert entry["details"] == {
        "before": {"artifact_name": "other-record", "version": version},
        "after": {"artifact_name": None, "version": None},
    }


def test_scanner_settings_do_not_change_without_their_entry(connected, db):
    repo = repositories(connected)["web-app"]["id"]
    with refusing(connected.workspace, "scanner.trust_changed"):
        refused(lambda: save(connected, repo, trust_default_branch_only=False))
    rows = db.http.get(
        "repository_scanner_settings", params={"repository_id": f"eq.{repo}", "select": "*"}
    ).json()
    assert all(row["trust_default_branch_only"] for row in rows)


def test_long_settings_are_shortened_in_the_entry_and_can_still_be_cleared(connected, db):
    repo = repositories(connected)["web-app"]["id"]
    db.delete("repository_scanner_settings", repository_id=repo)
    # Nothing but the API limits the length, and an admin can write the row directly.
    long, other = "c" * 9000, "c" * 8999 + "d"
    since = mark(connected.workspace)

    response = connected.admin.rest.insert(
        "repository_scanner_settings", {"repository_id": repo, "check_name": long}
    )
    assert response.status_code == 201, response.text
    for value in (other, None):
        response = connected.admin.rest.update(
            "repository_scanner_settings", {"check_name": value}, repository_id=repo
        )
        assert response.is_success, response.text

    short = "c" * 200
    assert [row["details"] for row in added(connected.workspace, since)] == [
        {"before": {"check_name": None}, "after": {"check_name": short}},
        # They differ only past what is stored, and are still a change.
        {"before": {"check_name": short}, "after": {"check_name": short}},
        {"before": {"check_name": short}, "after": {"check_name": None}},
    ]


# --- History deletion ----------------------------------------------------------------------


def test_deleting_history_is_one_entry_with_the_review_count(world):
    workspace = world.workspace
    reviews = len(world.db.select("scan_reviews", repository_id=world.repo))
    assert save(world.team, world.repo, trust_default_branch_only=False).status_code == 200
    disconnect(world)
    since = mark(workspace)

    assert delete_history(world.team.admin, workspace, world.repo).status_code == 200

    entry = one(added(workspace, since), "repository.history_deleted")
    assert reviews > 0 and entry["details"] == {"review_count": reviews}
    assert (entry["category"], entry["target_type"], entry["target_id"], entry["actor_id"]) == (
        "github",
        "repository",
        world.repo,
        world.team.admin.id,
    )
    assert entry["target_label"] == full(world.team, "web-app")

    since = mark(workspace)
    assert delete_history(world.team.admin, workspace, world.repo).status_code == 200
    assert added(workspace, since) == []


def test_history_is_not_deleted_without_its_entry(world):
    disconnect(world)
    with refusing(world.workspace, "repository.history_deleted"):
        refused(lambda: delete_history(world.team.admin, world.workspace, world.repo))
    assert world.db.select("repositories", id=world.repo)
    assert world.db.select("scan_reviews", repository_id=world.repo)


# --- The GitHub App ------------------------------------------------------------------------


def create_app(team, blank, api, code: str):
    blank.create_manifest_app(code)
    started = start(team.admin, team.workspace)
    assert started.status_code == 200, started.text
    return land(api, started.json()["state"], code)


@pytest.mark.stored_app
@pytest.mark.xdist_group("github-app-row")
def test_creating_the_github_app_is_recorded_with_its_name(team, blank, api):
    make_platform_owner(team.admin)
    since = mark(team.workspace)

    response = create_app(team, blank, api, f"code-{uuid.uuid4().hex}")
    assert response.status_code == 302

    entry = one(added(team.workspace, since), "github.app_created")
    assert (entry["target_type"], entry["target_id"], entry["target_label"], entry["details"]) == (
        "github_app",
        None,
        "policy-desk-manifest",
        {},
    )
    assert (entry["actor_kind"], entry["actor_id"]) == ("user", team.admin.id)


@pytest.mark.stored_app
@pytest.mark.xdist_group("github-app-row")
def test_the_github_app_is_not_stored_without_its_entry(team, blank, api, db):
    make_platform_owner(team.admin)
    with refusing(team.workspace, "github.app_created"):
        response = create_app(team, blank, api, f"code-{uuid.uuid4().hex}")
    assert "reason=github_error" in response.headers["location"]
    stored = db.http.get("github_app_credentials", params={"select": "app_id"}).json()
    assert stored == []


@pytest.mark.stored_app
@pytest.mark.xdist_group("github-app-row")
def test_only_a_new_app_is_recorded_and_no_entry_holds_a_credential(team, blank, api, db):
    make_platform_owner(team.admin)
    code = f"code-{uuid.uuid4().hex}"
    since = mark(team.workspace)
    create_app(team, blank, api, code)
    one(added(team.workspace, since), "github.app_created")
    [stored] = db.http.get("github_app_credentials", params={"select": "*"}).json()

    # The same App with new credentials, saved the way the server saves them.
    rotated = {
        **stored,
        "client_id": "Iv1.rotated",
        "encrypted_client_secret": "rotated-client-secret",
        "encrypted_private_key": "rotated-private-key",
        "encrypted_webhook_secret": "rotated-webhook-secret",
    }
    since = mark(team.workspace)
    github_app_credentials.save_credentials_row(get_admin_client(), rotated)
    assert added(team.workspace, since) == []

    github_app_credentials.save_credentials_row(
        get_admin_client(), {**rotated, "app_id": stored["app_id"] + 1}
    )
    one(added_any(team.workspace, since), "github.app_created")

    logged = json.dumps(entries(team.workspace))
    credentials = [
        f"client-secret-{code}",
        f"webhook-secret-{code}",
        app_key()[0].splitlines()[1],
        "PRIVATE KEY",
        "Iv1.",
        *[value for name, value in stored.items() if name.startswith("encrypted_")],
        *[value for name, value in rotated.items() if name.startswith("encrypted_")],
    ]
    assert [value for value in credentials if value in logged] == []
