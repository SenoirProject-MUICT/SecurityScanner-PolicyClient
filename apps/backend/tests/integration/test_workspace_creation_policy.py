"""Workspace creation follows the registration settings inside one database transaction."""

import os
import re
import subprocess
from datetime import UTC, datetime
from pathlib import Path

import pytest

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]

OPEN = "openRegistration"
ANYONE = "allowWorkspaceCreationWhenClosed"


@pytest.fixture
def flags(db):
    """Set a stored setting; None removes the row."""

    def put(key: str, enabled: bool | None) -> None:
        assert db.delete("feature_flags", key=key).is_success
        if enabled is not None:
            assert db.insert("feature_flags", {"key": key, "enabled": enabled}).is_success

    yield put
    put(OPEN, True)
    put(ANYONE, None)


@pytest.fixture
def platform_owner(db, person):
    owner = person("Platform")
    claimed = {
        "owner_id": owner.id,
        "claimed_at": datetime.now(UTC).isoformat(),
        "setup_code_hash": None,
        "setup_code_expires_at": None,
    }
    assert db.update("platform_setup", claimed, singleton=True).is_success
    yield owner
    released = {"owner_id": None, "claimed_at": None}
    assert db.update("platform_setup", released, singleton=True).is_success


def may_create(someone) -> bool:
    return someone.get("/features").json()["canCreateWorkspace"]


def test_an_upgraded_server_still_lets_everyone_create(person, db):
    member = person("Member")
    assert [row["enabled"] for row in db.select("feature_flags", order="key", key=OPEN)] == [True]
    assert may_create(member) is True

    first = member.members("create-workspace", name="First").json()["workspace"]
    second = member.members("create-workspace", name="Second").json()["workspace"]

    assert (first["role"], first["isDefault"], second["isDefault"]) == ("owner", True, False)
    [membership] = db.select("workspace_memberships", workspace_id=first["workspaceId"])
    assert (membership["user_id"], membership["role"], membership["status"]) == (
        member.id,
        "owner",
        "active",
    )
    assert membership["email"] == member.email
    # The activity log still names the person, although one database function now does the writing.
    logged = member.rest.select("workspace_audit_log", workspace_id=first["workspaceId"])
    assert ("workspace.created", member.id) in [(row["action"], row["actor_id"]) for row in logged]


@pytest.mark.parametrize(
    ("open_registration", "anyone", "member_may"),
    [(False, None, False), (False, False, False), (False, True, True)],
)
def test_closed_registration_limits_who_creates_a_workspace(
    platform_owner, person, db, flags, open_registration, anyone, member_may
):
    member = person("Member")  # before closing: no new account is admitted afterwards
    flags(OPEN, open_registration)
    flags(ANYONE, anyone)

    response = member.members("create-workspace", name="Members own")

    assert may_create(member) is member_may
    if member_may:
        assert response.status_code == 200, response.text
    else:
        assert response.status_code == 403, response.text
        assert response.json()["code"] == "workspace_creation_closed"
        assert db.select("workspaces", created_by=member.id) == []
    assert may_create(platform_owner) is True
    assert platform_owner.members("create-workspace", name="Platform").status_code == 200


def test_a_server_with_no_stored_setting_stays_open(person, flags):
    flags(OPEN, None)
    member = person("Member")

    assert may_create(member) is True
    assert member.members("create-workspace", name="Still open").status_code == 200


def test_a_failed_membership_leaves_no_workspace_behind(person, db):
    member = person("Member")

    response = db.rpc(
        "create_workspace",
        {"p_user_id": member.id, "p_email": member.email, "p_display_name": None, "p_name": "Half"},
    )

    assert response.json()["code"] == "23502", response.text  # the membership insert failed
    assert db.select("workspaces", created_by=member.id) == []


def test_the_browser_cannot_create_a_workspace_around_the_api(person, anon, db):
    member = person("Member")
    call = {"p_user_id": member.id, "p_email": member.email, "p_display_name": "M", "p_name": "Own"}

    for rest in (member.rest, anon):
        assert rest.rpc("create_workspace", call).json()["code"] == "42501"
        refused = rest.rpc("can_create_workspace", {"p_user_id": member.id})
        assert refused.json()["code"] == "42501"
        assert not rest.insert("workspaces", {"name": "Own", "created_by": member.id}).is_success
    assert db.select("workspaces", created_by=member.id) == []


def test_creation_waits_for_a_settings_change_that_is_in_progress(person, db, flags):
    member = person("Member")
    flags(OPEN, True)
    config = Path(os.environ["VERIFY_SUPABASE_WORKDIR"], "supabase", "config.toml")
    project = re.search(r'^project_id\s*=\s*"([^"]+)"', config.read_text(), re.M)[1]
    change = subprocess.Popen(
        ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-qAt", "-U", "postgres"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    # A settings change holds this row lock until it commits, as set_platform_feature_flag does.
    change.stdin.write(
        "begin;\n"
        "select 'held' from public.platform_setup where singleton for update;\n"
        f"update public.feature_flags set enabled = false where key = '{OPEN}';\n"
        "select pg_sleep(3);\n"
        "commit;\n"
    )
    change.stdin.close()
    try:
        assert change.stdout.readline().strip() == "held"
        response = member.members("create-workspace", name="Late")
    finally:
        assert change.wait(timeout=30) == 0

    assert response.status_code == 403, response.text
    assert db.select("workspaces", created_by=member.id) == []
