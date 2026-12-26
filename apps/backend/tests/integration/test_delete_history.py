"""Deleting a disconnected repository's kept history: who may, when, and exactly what goes."""

import json
import subprocess
import threading
import time
from contextlib import contextmanager

import pytest

from tests.integration.conftest import Rest
from tests.integration.test_disconnected_history import ROLES, add_scan, as_role, history_of
from tests.integration.test_disconnected_repositories import (
    World,
    disconnect,
    history,
    ok,
    psql_command,
    reconnect,
    scan,
    world,  # noqa: F401
)
from tests.integration.test_github_connect import connected, installation  # noqa: F401

OWNER_ONLY = "Only the workspace owner can delete a repository's history."
RECONNECTED = "This repository is connected again, so nothing was deleted."
WRONG_NAME = "Type the repository name exactly to confirm."


def delete_history(person, workspace: str, repo: str, name: str = "web-app"):
    return person.post(f"/repositories/{repo}/history/delete", workspace, json={"name": name})


def direct_delete(rest, workspace: str, repo: str, name: str = "web-app"):
    return rest.rpc(
        "delete_repository_history",
        {"p_workspace_id": workspace, "p_repository_id": repo, "p_name": name},
    )


def deletion_of(person, workspace: str, path: str):
    return person.get(f"{path}/history-deletion", workspace)


def kept(world: World, repo: str | None = None) -> dict:  # noqa: F811
    """The repository's row and everything it kept, to show that nothing changed."""
    repo = repo or world.repo
    return {"row": world.db.select("repositories", id=repo), **history(world, repo)}


def fill_history(world: World) -> None:  # noqa: F811
    """A row in every table that hangs off a repository and can outlive a disconnect."""
    ok(
        world.db.insert(
            "repository_scanner_trust_events",
            {"repository_id": world.repo, "enabled": True, "changed_by_name": "Admin"},
        )
    )
    ok(
        world.db.insert(
            "repository_scanner_connection_probes", {"repository_id": world.repo, "running": False}
        )
    )
    add_scan(world, 21, pr=2)


ROW_COUNTS = """
select jsonb_object_agg(c.relname, (xpath('/row/n/text()',
  query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text::int)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p');
"""


def claims(user_id: str) -> str:
    """SQL that makes the rest of a psql transaction act as this signed-in user."""
    value = json.dumps({"sub": user_id, "role": "authenticated"})
    return f"select set_config('request.jwt.claims', '{value}', true);\nset local role authenticated;\n"


def test_exactly_that_repositorys_history_goes_and_every_other_table_is_untouched(world):  # noqa: F811
    fill_history(world)
    disconnect(world)
    owner = world.team.admin
    mine = history(world, world.repo)
    assert world.db.select("training_samples", repository_id=world.repo), "a sample to keep"
    # One snapshot for both counts, so rows that other tests commit meanwhile are not in the difference.
    result = subprocess.run(
        [*psql_command(), "-qtA"],
        input="begin isolation level repeatable read;\n"
        + ROW_COUNTS
        + claims(owner.id)
        + f"select public.delete_repository_history('{world.workspace}', '{world.repo}', 'web-app');\n"
        + "reset role;\n"
        + ROW_COUNTS
        + "rollback;\n",
        capture_output=True,
        text=True,
        check=True,
    )
    lines = [line for line in result.stdout.splitlines() if line.startswith("{")]
    before, after = json.loads(lines[0]), json.loads(lines[-1])

    changed = {
        table: after[table] - count for table, count in before.items() if after[table] != count
    }

    assert changed == {
        "repositories": -1,
        "scan_runs": -len(mine["runs"]),
        "scan_files": -len(mine["files"]),
        "scan_findings": -len(mine["findings"]),
        "scan_check_deliveries": -len(mine["runs"]),
        "scan_reviews": -len(mine["reviews"]),
        "scan_review_events": -len(mine["events"]),
        "scan_pull_authors": -1,
        "repository_scanner_settings": -1,
        "repository_scanner_trust_events": -1,
        "repository_scanner_connection_probes": -1,
        "repository_history_deletions": 1,
        # The one audit entry for the whole deletion.
        "workspace_audit_log": 1,
    }


def test_the_owner_deletes_one_repository_and_nothing_of_another(world, person):  # noqa: F811
    fill_history(world)
    # A second repository of this workspace and another workspace's repository, both with history.
    ok(world.db.update("repositories", {"is_linked": True}, id=world.api_repo))
    add_scan(world, 31, pr=1, repo=world.api_repo)
    stranger = person("Stranger")
    theirs = stranger.new_workspace("Elsewhere")
    [their_connection] = [
        ok(
            world.db.insert(
                "repository_connections",
                {
                    "workspace_id": theirs,
                    "provider": "github",
                    "installation_id": world.github_id + 1_000_000,
                    "account_login": "elsewhere",
                    "account_type": "Organization",
                },
            )
        )[0]
    ]
    [their_row] = ok(
        world.db.insert(
            "repositories",
            {
                "workspace_id": theirs,
                "connection_id": their_connection["id"],
                "provider": "github",
                "provider_repository_id": world.github_id + 1_000_000,
                "owner": "elsewhere",
                "name": "web-app",
                "full_name": "elsewhere/web-app",
                "html_url": "https://github.com/elsewhere/web-app",
            },
        )
    )
    scan(world.db, their_row, run_id=41, head="4" * 40, pr=1)
    disconnect(world)
    other, foreign = kept(world, world.api_repo), kept(world, their_row["id"])
    samples = world.db.select("training_samples", workspace_id=world.workspace)

    answer = ok(delete_history(world.team.admin, world.workspace, world.repo))

    [record] = world.db.select(
        "repository_history_deletions", order="repository_id", repository_id=world.repo
    )
    assert answer["repository_name"] == "web-app"
    assert answer["deleted_by_name"] == record["deleted_by_name"] == "Admin"
    assert answer["already_deleted"] is False
    assert record["deleted_by"] == world.team.admin.id
    assert record["deleted_at"]
    assert world.db.select("repositories", id=world.repo) == []
    for table in ("scan_runs", "scan_reviews", "scan_pull_authors", "repository_scanner_settings"):
        order = "repository_id" if table != "scan_runs" and table != "scan_reviews" else "id"
        assert world.db.select(table, order=order, repository_id=world.repo) == [], table
    assert (kept(world, world.api_repo), kept(world, their_row["id"])) == (other, foreign)
    assert world.db.select("training_samples", workspace_id=world.workspace) == samples
    listed = ok(world.team.admin.get("/repositories/disconnected", world.workspace))
    assert world.repo not in [item["id"] for item in listed]


@pytest.mark.parametrize("role", ["security_admin", "reviewer"])
def test_only_the_owner_may_delete_by_api_or_by_a_direct_call(world, role):  # noqa: F811
    person = as_role(world, role)
    disconnect(world)
    before = kept(world)

    by_api = delete_history(person, world.workspace, world.repo)
    by_call = direct_delete(person.rest, world.workspace, world.repo)

    assert (by_api.status_code, by_api.json()["detail"]) == (403, OWNER_ONLY)
    assert (by_call.status_code, by_call.json()["message"]) == (403, OWNER_ONLY)
    assert kept(world) == before


def test_another_workspace_can_delete_none_of_it(world, person, anon):  # noqa: F811
    disconnect(world)
    stranger = person("Stranger")
    theirs = stranger.new_workspace("Elsewhere")
    before = kept(world)

    # Naming the real workspace they are not in, and naming their own with this repository.
    assert delete_history(stranger, world.workspace, world.repo).status_code == 403
    assert direct_delete(stranger.rest, world.workspace, world.repo).status_code == 403
    assert delete_history(stranger, theirs, world.repo).status_code == 404
    assert direct_delete(stranger.rest, theirs, world.repo).status_code == 404
    assert direct_delete(anon, world.workspace, world.repo).status_code in (401, 403)
    assert kept(world) == before


def test_no_member_can_delete_or_write_the_rows_directly(world):  # noqa: F811
    disconnect(world)
    rest = world.team.admin.rest
    before = kept(world)

    assert rest.delete("repositories", id=world.repo).status_code == 403
    assert rest.delete("scan_runs", repository_id=world.repo).status_code == 403
    assert rest.delete("scan_reviews", repository_id=world.repo).status_code == 403
    assert rest.delete("repository_scanner_settings", repository_id=world.repo).status_code == 403
    assert kept(world) == before


def test_nobody_can_edit_the_record_of_a_delete(world):  # noqa: F811
    disconnect(world)
    ok(delete_history(world.team.admin, world.workspace, world.repo))
    record = world.db.select(
        "repository_history_deletions", order="repository_id", repository_id=world.repo
    )
    for person in (world.team.admin, world.team.member):
        rest: Rest = person.rest
        table, row = "repository_history_deletions", {"repository_id": world.repo}
        assert rest.update(table, {"deleted_by_name": "Someone"}, **row).status_code == 403
        assert rest.delete(table, **row).status_code == 403
        forged = record[0] | {"repository_id": world.api_repo}
        assert rest.insert(table, forged).status_code == 403

    assert record == world.db.select(
        "repository_history_deletions", order="repository_id", repository_id=world.repo
    )


def records_as(person, columns: str, **filters):
    """What a member can read of the records with their own token, past the API."""
    return person.rest.http.get(
        "repository_history_deletions", params={"select": columns, **filters}
    )


def deleted_review(person, workspace: str, review: str):
    return person.rest.rpc(
        "review_history_deletion", {"p_workspace_id": workspace, "p_review_id": review}
    )


SHOWN = "repository_id,workspace_id,repository_name,deleted_by_name,deleted_at"


@pytest.mark.parametrize("role", ROLES)
def test_the_record_does_not_say_how_many_reviews_there_were(world, role):  # noqa: F811
    person = as_role(world, role)
    disconnect(world)
    ok(delete_history(world.team.admin, world.workspace, world.repo))

    assert ok(records_as(person, SHOWN))[0]["repository_name"] == "web-app"
    for columns in ("*", "review_ids", "deleted_by", "provider_repository_id"):
        assert records_as(person, columns).status_code == 403, columns
    probe = records_as(person, "repository_id", review_ids=f"cs.{{{world.review['id']}}}")
    assert probe.status_code == 403


def test_a_review_link_is_answered_only_to_that_workspaces_members(world, person, anon):  # noqa: F811
    disconnect(world)
    ok(delete_history(world.team.admin, world.workspace, world.repo))
    stranger = person("Stranger")
    theirs = stranger.new_workspace("Elsewhere")
    review = world.review["id"]

    answer = ok(deleted_review(world.team.member, world.workspace, review))

    assert set(answer) == {"repository_name", "deleted_by_name", "deleted_at"}
    assert (answer["repository_name"], answer["deleted_by_name"]) == ("web-app", "Admin")
    for workspace in (world.workspace, theirs):
        assert ok(deleted_review(stranger, workspace, review)) is None
    unsigned = anon.rpc(
        "review_history_deletion", {"p_workspace_id": world.workspace, "p_review_id": review}
    )
    assert unsigned.status_code in (401, 403)


def test_an_owner_who_handed_the_workspace_over_can_no_longer_delete(world):  # noqa: F811
    person = as_role(world, "security_admin")
    disconnect(world)
    owner = world.team.admin
    membership = owner.membership_in(world.workspace, person)
    ok(owner.members("transfer-ownership", world.workspace, memberId=membership["id"]))

    assert delete_history(owner, world.workspace, world.repo).status_code == 403
    assert direct_delete(owner.rest, world.workspace, world.repo).status_code == 403
    ok(delete_history(person, world.workspace, world.repo))


@pytest.mark.parametrize("name", ["", "Web-App", "web-app ", "web-ap", "acme/web-app", "api"])
def test_the_typed_name_must_match_exactly(world, name):  # noqa: F811
    disconnect(world)
    before = kept(world)

    by_api = delete_history(world.team.admin, world.workspace, world.repo, name)
    by_call = direct_delete(world.team.admin.rest, world.workspace, world.repo, name)

    assert by_api.status_code == 422
    assert (by_call.status_code, by_call.json()["message"]) == (422, WRONG_NAME)
    assert kept(world) == before


def test_a_connected_repository_keeps_its_history_also_after_a_reconnect(world):  # noqa: F811
    owner = world.team.admin
    connected_now = delete_history(owner, world.workspace, world.repo)
    disconnect(world)
    reconnect(world, world.team.installation)
    before = kept(world)

    again = delete_history(owner, world.workspace, world.repo)
    by_call = direct_delete(owner.rest, world.workspace, world.repo)

    for response in (connected_now, again):
        assert (response.status_code, response.json()["detail"]) == (409, RECONNECTED)
    assert (by_call.status_code, by_call.json()["message"]) == (409, RECONNECTED)
    assert kept(world) == before


def test_a_second_delete_is_harmless_and_says_already_deleted(world):  # noqa: F811
    owner = world.team.admin
    disconnect(world)
    first = ok(delete_history(owner, world.workspace, world.repo))

    second = ok(delete_history(owner, world.workspace, world.repo))

    assert second == first | {"already_deleted": True}
    assert (
        len(
            world.db.select(
                "repository_history_deletions", order="repository_id", repository_id=world.repo
            )
        )
        == 1
    )


@pytest.mark.parametrize("role", ROLES)
def test_old_links_say_who_deleted_it_and_when(world, role):  # noqa: F811
    person = as_role(world, role)
    disconnect(world)
    repository = f"/repositories/{world.repo}"
    review = f"/scan-reviews/{world.review['id']}"
    assert deletion_of(person, world.workspace, repository).status_code == 404
    assert deletion_of(person, world.workspace, review).status_code == 404

    deleted = ok(delete_history(world.team.admin, world.workspace, world.repo))

    expected = {key: deleted[key] for key in ("repository_name", "deleted_by_name", "deleted_at")}
    assert ok(deletion_of(person, world.workspace, repository)) == expected
    assert ok(deletion_of(person, world.workspace, review)) == expected
    never = "/scan-reviews/00000000-0000-4000-8000-000000000000"
    assert deletion_of(person, world.workspace, never).status_code == 404
    assert history_of(world, person).status_code == 404
    assert person.get(f"/scans/{world.scan['id']}", world.workspace).status_code == 404


def test_another_workspace_learns_nothing_from_an_old_link(world, person):  # noqa: F811
    disconnect(world)
    ok(delete_history(world.team.admin, world.workspace, world.repo))
    stranger = person("Stranger")
    theirs = stranger.new_workspace("Elsewhere")

    for path in (f"/repositories/{world.repo}", f"/scan-reviews/{world.review['id']}"):
        assert deletion_of(stranger, theirs, path).status_code == 404
        assert deletion_of(stranger, world.workspace, path).status_code == 403
    assert ok(records_as(stranger, SHOWN)) == []


def test_a_reconnect_after_a_delete_starts_fresh(world):  # noqa: F811
    disconnect(world)
    ok(delete_history(world.team.admin, world.workspace, world.repo))

    reconnect(world, world.team.installation)

    [row] = world.db.select(
        "repositories", workspace_id=world.workspace, provider_repository_id=world.github_id
    )
    assert row["id"] != world.repo
    assert world.db.select("scan_runs", repository_id=row["id"]) == []
    assert row["last_gap_started_at"] is None


@contextmanager
def held(statements: str):
    """A transaction that has run these statements and holds their locks until the block ends."""
    session = subprocess.Popen(
        psql_command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    session.stdin.write(f"begin;\n{statements}\nselect 'holding';\n")
    session.stdin.flush()
    for line in session.stdout:
        if line.strip() == "holding":
            break
    try:
        yield
    finally:
        session.communicate("commit;\n", timeout=30)
        assert session.returncode == 0


def waiting_for(statements: str, action):
    """Runs the action while the statements' transaction is open; says whether it had to wait."""
    answers = []
    thread = threading.Thread(target=lambda: answers.append(action()))
    with held(statements):
        thread.start()
        time.sleep(1)
        waited = thread.is_alive()
    thread.join(timeout=30)
    assert answers, "the action did not finish"
    return waited, answers[0]


def deleting(world: World) -> str:  # noqa: F811
    """A delete by the owner that has not committed yet."""
    return (
        claims(world.team.admin.id)
        + f"select public.delete_repository_history('{world.workspace}', '{world.repo}', 'web-app');\n"
        + "reset role;"
    )


def test_a_reconnect_that_is_under_way_wins_completely(world):  # noqa: F811
    disconnect(world)
    before = history(world, world.repo)
    reconnecting = (
        "with connection as (insert into public.repository_connections"
        " (workspace_id, provider, installation_id, account_login, account_type)"
        f" values ('{world.workspace}', 'github', {world.github_id + 2_000_000}, 'acme', 'Organization')"
        " returning id)\n"
        "update public.repositories set connection_id = (select id from connection)"
        f" where id = '{world.repo}';"
    )

    waited, answer = waiting_for(
        reconnecting, lambda: delete_history(world.team.admin, world.workspace, world.repo)
    )

    assert waited, answer.text
    assert (answer.status_code, answer.json()["detail"]) == (409, RECONNECTED)
    assert history(world, world.repo)["runs"] == before["runs"]


def test_a_delete_that_is_under_way_wins_over_a_reconnect(world):  # noqa: F811
    disconnect(world)

    waited, _ = waiting_for(deleting(world), lambda: reconnect(world, world.team.installation))

    assert waited
    [row] = world.db.select(
        "repositories", workspace_id=world.workspace, provider_repository_id=world.github_id
    )
    assert row["id"] != world.repo
    assert world.db.select("scan_runs", repository_id=row["id"]) == []


def test_an_import_still_running_stores_nothing_around_a_delete(world):  # noqa: F811
    """It was read while connected. The store only takes a repository its connection still has."""
    [connected_row] = world.db.select("repositories", id=world.repo)
    disconnect(world)

    with held(deleting(world)):
        scan(world.db, connected_row, run_id=51, head="5" * 40, pr=1)
    scan(world.db, connected_row, run_id=52, head="6" * 40, pr=1)

    assert world.db.select("repositories", id=world.repo) == []
    assert world.db.select("scan_runs", repository_id=world.repo) == []


def test_a_delete_waits_for_an_imports_write_and_takes_it_too(world):  # noqa: F811
    disconnect(world)
    author = (
        "insert into public.scan_pull_authors (repository_id, pr_number, author_id)"
        f" values ('{world.repo}', 7, 9001);"
    )

    waited, answer = waiting_for(
        author, lambda: delete_history(world.team.admin, world.workspace, world.repo)
    )

    assert waited, answer.text
    ok(answer)
    assert world.db.select("scan_pull_authors", order="pr_number", repository_id=world.repo) == []


def test_ownership_that_moves_during_a_delete_is_read_again(world):  # noqa: F811
    person = as_role(world, "security_admin")
    disconnect(world)
    owner = world.team.admin
    membership = owner.membership_in(world.workspace, person)
    transfer = (
        f"select public.transfer_workspace_ownership('{world.workspace}', '{owner.id}',"
        f" '{membership['id']}');"
    )
    before = kept(world)

    waited, answer = waiting_for(
        transfer, lambda: direct_delete(owner.rest, world.workspace, world.repo)
    )

    assert waited, answer.text
    assert answer.status_code == 403
    assert kept(world) == before
