"""What the workspace audit log records for policies, labels, members, join codes, API keys and
workspace settings.

Each test drives the real route. ``recorded`` first runs the action while its entry cannot be written,
and checks that nothing changed, then runs it again and returns the entries it wrote.
"""

import json
import uuid
from contextlib import contextmanager
from datetime import datetime

import httpx
import pytest
from postgrest.exceptions import APIError

from tests.integration.test_audit_log import TABLE, sql
from tests.integration.test_profile_images import PNG_1PX

REFUSED = "the entry was refused"


def last_id() -> int:
    return int(sql(f"select coalesce(max(id), 0) from {TABLE};"))


def written(workspace: str, mark: int) -> list[dict]:
    return json.loads(
        sql(
            "select coalesce(json_agg(entry order by entry.id), '[]') from "
            f"{TABLE} entry where entry.workspace_id = '{uuid.UUID(workspace)}' "
            f"and entry.id > {int(mark)};"
        )
    )


def rows(table: str, workspace: str, column: str = "workspace_id") -> list[dict]:
    return json.loads(
        sql(
            "select coalesce(json_agg(row order by row::text), '[]') from "
            f"public.{table} row where row.{column} = '{uuid.UUID(workspace)}';"
        )
    )


@contextmanager
def unwritable(condition: str):
    """No entry that matches ``condition`` can be written, as if the log were broken."""
    name = f"zz_refuse_{uuid.uuid4().hex[:12]}"
    sql(f"""
        create function public.{name}() returns trigger language plpgsql as
        $$ begin raise exception '{REFUSED}'; end $$;
        create trigger {name} before insert on {TABLE}
        for each row when ({condition}) execute function public.{name}();
    """)
    try:
        yield
    finally:
        sql(f"drop trigger {name} on {TABLE}; drop function public.{name}();")


def refused(act) -> None:
    """The request fails: the database error either surfaces here or becomes an error response."""
    try:
        response = act()
    except APIError as error:
        assert REFUSED in str(error.message), error
        return
    assert not response.is_success, response.text


def succeeded(act):
    response = act()
    assert response.is_success, response.text
    return response


def recorded(workspace: str, act, state, condition: str | None = None):
    """The action fails and changes nothing without its entry; then it returns (response, entries)."""
    before = state()
    mark = last_id()
    with unwritable(condition or f"new.workspace_id = '{workspace}'"):
        refused(act)
    assert state() == before, "the change must be rolled back with its entry"
    assert written(workspace, mark) == []
    response = succeeded(act)
    new = written(workspace, mark)
    assert all(entry["actor_kind"] == "user" for entry in new), new
    return response, new


def unrecorded(workspace: str, act):
    """The request succeeds and writes nothing."""
    mark = last_id()
    response = succeeded(act)
    assert written(workspace, mark) == []
    return response


def brief(entries: list[dict]) -> list[tuple]:
    return [
        (e["action"], e["target_type"], e["target_id"], e["target_label"], e["details"])
        for e in entries
    ]


def actions(entries: list[dict]) -> list[str]:
    return [entry["action"] for entry in entries]


def status(before: str, after: str) -> dict:
    return {"before": {"status": before}, "after": {"status": after}}


def instant(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def assert_absent(entries: list[dict], *secrets: str) -> None:
    text = json.dumps(entries, ensure_ascii=False).lower()
    for secret in secrets:
        assert secret.lower() not in text, secret


# --- Workspaces and policies ---------------------------------------------------------------


def test_creating_a_workspace_writes_one_entry(person):
    owner = person("Ada")
    name = f"Fernwood {uuid.uuid4().hex[:8]}"

    def mine():
        return sql(f"select count(*) from public.workspaces where created_by = '{owner.id}';")

    mark = last_id()
    with unwritable(f"new.actor_id = '{owner.id}'"):
        refused(lambda: owner.members("create-workspace", name=name))
    assert mine() == "0"

    workspace = succeeded(lambda: owner.members("create-workspace", name=name)).json()["workspace"][
        "workspaceId"
    ]

    [entry] = written(workspace, mark)
    assert brief([entry]) == [("workspace.created", "workspace", workspace, name, {})]
    assert (entry["actor_id"], entry["actor_name"], entry["actor_kind"]) == (
        owner.id,
        "Ada",
        "user",
    )


def test_a_policy_from_creation_to_deletion(team):
    ws, owner = team.workspace, team.admin

    def policies():
        return rows("policies", ws)

    body = {
        "name": "Passwords",
        "description": "SECRET RULE TEXT",
        "status": "draft",
        "severity": "high",
        "labels": ["Access"],
    }
    response, new = recorded(ws, lambda: owner.post("/policies", ws, json=body), policies)
    policy = response.json()
    # "Access" was not in the library, so creating the policy added it.
    assert actions(new) == ["label.created", "policy.created"]
    new = new[1:]
    assert brief(new) == [
        (
            "policy.created",
            "policy",
            policy["id"],
            "Passwords",
            {"version": 1, "status": "draft", "severity": "high"},
        )
    ]
    assert new[0]["actor_role"] == "owner"

    change = {
        **body,
        "name": "Passwords v2",
        "description": "OTHER RULE TEXT",
        "severity": "low",
        "labels": ["Network"],
        "effectiveFrom": "2026-01-02",
        "expectedVersion": 1,
    }
    new_label(owner, ws, "Network")
    _, new = recorded(ws, lambda: owner.put(f"/policies/{policy['id']}", ws, json=change), policies)
    assert brief(new) == [
        (
            "policy.edited",
            "policy",
            policy["id"],
            "Passwords v2",
            {
                "changed_fields": [
                    "name",
                    "description",
                    "labels",
                    "severity",
                    "effective_from",
                ],
                "changed_fields_total": 5,
                "before": {
                    "version": 1,
                    "name": "Passwords",
                    "labels": ["Access"],
                    "labels_total": 1,
                    "severity": "high",
                    "effective_from": None,
                },
                "after": {
                    "version": 2,
                    "name": "Passwords v2",
                    "labels": ["Network"],
                    "labels_total": 1,
                    "severity": "low",
                    "effective_from": "2026-01-02",
                },
            },
        )
    ]
    assert_absent(new, "RULE TEXT")

    same = {**change, "expectedVersion": 2}
    unrecorded(ws, lambda: owner.put(f"/policies/{policy['id']}", ws, json=same))

    _, new = recorded(ws, lambda: owner.delete(f"/policies/{policy['id']}", ws), policies)
    assert brief(new) == [
        (
            "policy.deleted",
            "policy",
            policy["id"],
            "Passwords v2",
            {"version": 2, "status": "draft"},
        )
    ]


def test_publishing_and_turning_a_policy_off_and_on(team):
    ws, owner = team.workspace, team.admin
    policy = owner.policy(ws, status="draft")
    path = f"/policies/{policy['id']}"

    def policies():
        return rows("policies", ws)

    def set_status(value):
        return lambda: owner.patch(f"{path}/status", ws, json={"status": value})

    _, new = recorded(ws, lambda: owner.post(f"{path}/publish", ws), policies)
    assert brief(new) == [
        (
            "policy.published",
            "policy",
            policy["id"],
            "Passwords",
            {"version": 1, **status("draft", "active")},
        )
    ]
    _, new = recorded(ws, set_status("inactive"), policies)
    assert [(e["action"], e["details"]) for e in new] == [
        ("policy.turned_off", status("active", "inactive"))
    ]
    unrecorded(ws, set_status("inactive"))
    _, new = recorded(ws, set_status("active"), policies)
    assert [(e["action"], e["details"]) for e in new] == [
        ("policy.turned_on", status("inactive", "active"))
    ]


def test_the_review_workflow(team):
    ws, owner = team.workspace, team.admin

    def policies():
        return rows("policies", ws)

    def workspaces():
        return rows("workspaces", ws, "id")

    _, new = recorded(
        ws,
        lambda: owner.put("/workspace-settings", ws, json={"policyReviewEnabled": True}),
        workspaces,
    )
    assert brief(new) == [
        (
            "workspace.review_setting_changed",
            "workspace",
            ws,
            "Team",
            {"before": {"enabled": False}, "after": {"enabled": True}},
        )
    ]
    policy = owner.policy(ws, status="draft")
    path = f"/policies/{policy['id']}"

    def decide(step, **body):
        return lambda: owner.post(f"{path}/{step}", ws, json=body)

    def one(new, action, details):
        assert [(e["action"], e["target_id"], e["details"]) for e in new] == [
            (action, policy["id"], details)
        ]

    _, new = recorded(ws, decide("submit", note="PLEASE LOOK"), policies)
    one(new, "policy.submitted", {"version": 1, "has_note": True})
    assert_absent(new, "PLEASE LOOK")
    _, new = recorded(ws, decide("reject", note="NOT YET", expectedVersion=1), policies)
    one(new, "policy.rejected", {"version": 1, "has_note": True, "self_approved": True})
    assert_absent(new, "NOT YET")
    _, new = recorded(ws, decide("submit"), policies)
    one(new, "policy.submitted", {"version": 1, "has_note": False})
    _, new = recorded(ws, decide("approve", expectedVersion=1), policies)
    one(new, "policy.approved", {"version": 1, "has_note": False, "self_approved": True})

    change = {"name": "Passwords", "description": "New text", "status": "pending"}
    _, new = recorded(
        ws, lambda: owner.put(path, ws, json={**change, "expectedVersion": 1}), policies
    )
    assert [(e["action"], e["details"]) for e in new] == [
        (
            "policy.edited",
            {
                "changed_fields": ["description"],
                "changed_fields_total": 1,
                "before": {"version": 1},
                "after": {"version": 2},
            },
        ),
        ("policy.submitted", {"version": 2, "has_note": False, **status("active", "pending")}),
    ]

    succeeded(decide("approve", expectedVersion=2))
    back = {**change, "description": "Newer text", "status": "draft", "expectedVersion": 2}
    _, new = recorded(ws, lambda: owner.put(path, ws, json=back), policies)
    assert actions(new) == ["policy.edited", "policy.moved_to_draft"]
    assert new[1]["details"] == {"version": 3, **status("active", "draft")}


def test_turning_review_off_writes_one_entry(team):
    ws, owner = team.workspace, team.admin
    owner.review(ws, True)
    waiting = owner.policy(ws, status="pending")
    rejected = owner.policy(ws, name="Tokens", status="pending")
    succeeded(
        lambda: owner.post(
            f"/policies/{rejected['id']}/reject", ws, json={"note": "no", "expectedVersion": 1}
        )
    )

    def state():
        return rows("policies", ws), rows("workspaces", ws, "id")

    def turn_off():
        return owner.put("/workspace-settings", ws, json={"policyReviewEnabled": False})

    _, new = recorded(ws, turn_off, state)

    assert brief(new) == [
        (
            "workspace.review_setting_changed",
            "workspace",
            ws,
            "Team",
            {"before": {"enabled": True}, "after": {"enabled": False}, "returned_to_draft": 2},
        )
    ]
    assert {row["status"] for row in rows("policies", ws)} == {"draft"}
    assert waiting["status"] == "pending"
    unrecorded(ws, turn_off)


@pytest.mark.parametrize("flag", ["labels", "review"])
def test_the_bulk_flag_cannot_hide_an_edit_or_an_approval(team, flag):
    ws = team.workspace
    team.admin.review(ws, True)
    policy = team.admin.policy(ws, status="pending")
    mark = last_id()

    sql(f"""
        begin;
        select set_config('zentra.audit_bulk', '{flag}', true);
        update public.policies set status = 'active', name = 'Changed', version = version + 1
        where id = '{policy["id"]}';
        commit;
    """)

    assert actions(written(ws, mark)) == ["policy.edited", "policy.approved"]


def test_an_over_long_stored_name_does_not_block_an_edit(team):
    """The database sets no length on a policy name, so one from before today's limit, or written
    directly, must not push an entry past 8 KB."""
    ws, owner = team.workspace, team.admin
    policy = owner.policy(ws, status="draft")
    sql(
        "update public.policies set name = repeat('x', 20000), version = 2 "
        f"where id = '{policy['id']}';"
    )
    mark = last_id()
    # Both names are cut to the same 200 characters; they differ, so both are still stored.
    sql(
        "update public.policies set name = repeat('x', 300), version = 3 "
        f"where id = '{policy['id']}';"
    )
    [shortened] = written(ws, mark)
    assert shortened["details"]["changed_fields"] == ["name"]
    assert shortened["details"]["before"]["name"] == "x" * 200
    assert shortened["details"]["after"]["name"] == "x" * 200

    change = {"name": "Short", "status": "draft", "expectedVersion": 3}
    mark = last_id()

    succeeded(lambda: owner.put(f"/policies/{policy['id']}", ws, json=change))

    [edited] = written(ws, mark)
    assert edited["details"]["before"]["name"] == "x" * 200
    assert edited["details"]["after"]["name"] == "Short"


def test_long_label_lists_are_capped_and_still_fit(team):
    ws, owner = team.workspace, team.admin
    first = [f"ความปลอดภัยของข้อมูล{n:02}" for n in range(50)]
    second = [f"การจัดการรหัสผ่านใหม่{n:02}" for n in range(50)]
    policy = owner.policy(ws, name="น" * 160, status="draft", labels=first)
    # An update only takes labels that are already in the library.
    owner.policy(ws, name="Library", status="draft", labels=second)
    change = {
        "name": "ม" * 160,
        "status": "draft",
        "labels": second,
        "expectedVersion": 1,
    }
    mark = last_id()

    succeeded(lambda: owner.put(f"/policies/{policy['id']}", ws, json=change))

    [edited] = [e for e in written(ws, mark) if e["action"] == "policy.edited"]
    for side, sent in (("before", first), ("after", second)):
        listed = edited["details"][side]["labels"]
        assert edited["details"][side]["labels_total"] == 50
        assert 0 < len(listed) <= 20 and listed == sent[: len(listed)]


# --- Labels --------------------------------------------------------------------------------


def new_label(owner, ws: str, name: str, **values) -> str:
    response = owner.post("/labels", ws, json={"name": name, **values})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_labels_are_recorded_once_for_each_action(team):
    ws, owner = team.workspace, team.admin

    def state():
        return rows("policy_labels", ws), rows("policies", ws)

    response, new = recorded(
        ws,
        lambda: owner.post("/labels", ws, json={"name": "Access", "color": "amber"}),
        state,
    )
    label = response.json()["id"]
    assert brief(new) == [
        ("label.created", "label", label, "Access", {"name": "Access", "color": "amber"})
    ]

    owner.policy(ws, labels=["Access"])
    owner.policy(ws, name="Tokens", labels=["Access"])
    change = {"name": "Identity", "color": "blue", "description": "SECRET LABEL TEXT"}
    _, new = recorded(ws, lambda: owner.patch(f"/labels/{label}", ws, json=change), state)
    assert brief(new) == [
        (
            "label.edited",
            "label",
            label,
            "Identity",
            {
                "changed_fields": ["name", "color", "description"],
                "changed_fields_total": 3,
                "before": {"name": "Access", "color": "amber"},
                "after": {"name": "Identity", "color": "blue"},
            },
        )
    ]
    assert_absent(new, "SECRET LABEL TEXT")
    unrecorded(ws, lambda: owner.patch(f"/labels/{label}", ws, json=change))

    # Only text that is not stored: the entry still says what changed.
    described = {**change, "description": "MORE SECRET LABEL TEXT"}
    _, new = recorded(ws, lambda: owner.patch(f"/labels/{label}", ws, json=described), state)
    assert brief(new) == [
        (
            "label.edited",
            "label",
            label,
            "Identity",
            {"changed_fields": ["description"], "changed_fields_total": 1},
        )
    ]

    mark = last_id()
    response = owner.delete(f"/labels/{label}", ws)
    assert response.status_code == 409, response.text
    assert written(ws, mark) == []

    other = new_label(owner, ws, "Network")
    policy_ids = [row["id"] for row in rows("policies", ws)]

    def choose(add, remove):
        body = {"add": add, "remove": remove}
        return lambda: owner.post(f"/labels/{other}/policies", ws, json=body)

    _, new = recorded(ws, choose(policy_ids, []), state)
    assert brief(new) == [
        ("label.policies_changed", "label", other, "Network", {"added": 2, "removed": 0})
    ]
    unrecorded(ws, choose(policy_ids, []))
    _, new = recorded(ws, choose([], policy_ids[:1]), state)
    assert new[0]["details"] == {"added": 0, "removed": 1}

    _, new = recorded(
        ws,
        lambda: owner.post(f"/labels/{other}/merge", ws, json={"targetId": label}),
        state,
    )
    assert brief(new) == [
        ("label.merged", "label", other, "Network", {"into": "Identity", "policy_count": 1})
    ]

    _, new = recorded(
        ws,
        lambda: owner.delete(f"/labels/{label}", ws, params={"remove_from_policies": True}),
        state,
    )
    assert brief(new) == [("label.deleted", "label", label, "Identity", {"policy_count": 2})]

    unused = new_label(owner, ws, "Unused")
    _, new = recorded(ws, lambda: owner.delete(f"/labels/{unused}", ws), state)
    assert brief(new) == [("label.deleted", "label", unused, "Unused", {"policy_count": 0})]


@pytest.mark.parametrize(
    "name",
    [
        "update_policy_label",
        "delete_policy_label",
        "merge_policy_labels",
        "set_policy_label_policies",
        "set_workspace_policy_review",
    ],
)
def test_the_functions_that_write_their_own_entry_stay_server_only(name):
    query = (
        "select p.prosecdef, has_function_privilege('anon', p.oid, 'execute'), "
        "has_function_privilege('authenticated', p.oid, 'execute'), "
        "has_function_privilege('service_role', p.oid, 'execute'), "
        "array_to_string(p.proconfig, ',') from pg_proc p "
        f"where p.pronamespace = 'public'::regnamespace and p.proname = '{name}';"
    )
    assert sql(query) == 't|f|f|t|search_path=""'


def test_no_audit_function_can_be_called_to_write_an_entry():
    """Also catches a later "grant execute on all functions"."""
    query = (
        "select coalesce(string_agg(p.proname || ':' || role, ', '), '') from pg_proc p "
        "cross join unnest(array['anon', 'authenticated', 'service_role']) role "
        "where p.pronamespace = 'public'::regnamespace and p.proname like 'audit\\_%' "
        "and has_function_privilege(role, p.oid, 'execute');"
    )
    assert sql(query) == ""


# --- Members -------------------------------------------------------------------------------


def memberships(ws: str):
    return lambda: rows("workspace_memberships", ws)


def test_invitations(team, person):
    ws, owner = team.workspace, team.admin
    sam = person("Sam")
    base = f"/workspaces/{ws}/email-invites"

    def state():
        return rows("workspace_email_invites", ws)

    response, new = recorded(
        ws, lambda: owner.post(base, json={"email": sam.email, "delivery": "copy"}), state
    )
    invite = response.json()["invite"]["id"]
    path = base + "/" + invite
    assert brief(new) == [("member.invited", "member", invite, "", {"role": "reviewer"})]
    assert_absent(new, sam.email, response.json()["inviteUrl"].split("#token=")[1])
    renewed, new = recorded(
        ws,
        lambda: owner.post(path + "/rotate", json={"delivery": "copy", "expectedGeneration": 1}),
        state,
    )
    assert [entry["action"] for entry in new] == ["member.invite_rotated"]
    proof = {"token": renewed.json()["inviteUrl"].split("#token=")[1]}
    _, new = recorded(
        ws, lambda: sam.post("/auth/email-invites/accept", json=proof), memberships(ws)
    )
    assert [(entry["action"], entry["actor_id"]) for entry in new] == [("member.joined", sam.id)]
    assert new[0]["details"] == {"role": "reviewer", "invited": True, "inviteId": invite}
    another = person("Ben")
    pending = owner.post(base, json={"email": another.email, "delivery": "copy"}).json()["invite"][
        "id"
    ]
    _, new = recorded(ws, lambda: owner.delete(base + "/" + pending), state)
    assert [entry["action"] for entry in new] == ["member.invite_cancelled"]


def test_joining_and_managing_a_member(team, person):
    ws, owner = team.workspace, team.admin
    sam = person("Sam")
    code = owner.join_code(ws)["code"]

    _, new = recorded(ws, lambda: sam.join(code), memberships(ws))
    member = owner.membership_in(ws, sam)["id"]
    assert brief(new) == [
        ("member.joined", "member", member, "Sam", {"role": "reviewer", "invited": False})
    ]

    def manage(action, **values):
        return lambda: owner.members(action, ws, memberId=member, **values)

    def one(new, action, details):
        assert brief(new) == [(action, "member", member, "Sam", details)]
        assert (new[0]["actor_id"], new[0]["actor_role"]) == (owner.id, "owner")

    _, new = recorded(ws, manage("set-role", role="security_admin"), memberships(ws))
    one(
        new,
        "member.role_changed",
        {"before": {"role": "reviewer"}, "after": {"role": "security_admin"}},
    )
    unrecorded(ws, manage("set-role", role="security_admin"))
    _, new = recorded(ws, manage("set-status", status="disabled"), memberships(ws))
    one(new, "member.disabled", status("active", "disabled"))
    unrecorded(ws, manage("set-status", status="disabled"))
    _, new = recorded(ws, manage("set-status", status="active"), memberships(ws))
    one(new, "member.enabled", status("disabled", "active"))
    _, new = recorded(ws, manage("remove"), memberships(ws))
    one(new, "member.removed", {"role": "security_admin"})

    succeeded(lambda: sam.join(code))
    member = owner.membership_in(ws, sam)["id"]
    _, new = recorded(ws, lambda: sam.members("leave-workspace", ws), memberships(ws))
    assert brief(new) == [("member.left", "member", member, "Sam", {"role": "reviewer"})]
    assert (new[0]["actor_id"], new[0]["actor_role"]) == (sam.id, "reviewer")


def test_transferring_ownership(team):
    ws, owner, sam = team.workspace, team.admin, team.member
    member = owner.membership_in(ws, sam)["id"]
    succeeded(lambda: owner.members("set-role", ws, memberId=member, role="security_admin"))

    _, new = recorded(
        ws, lambda: owner.members("transfer-ownership", ws, memberId=member), memberships(ws)
    )

    assert brief(new) == [
        (
            "member.ownership_transferred",
            "member",
            member,
            "Member",
            {"before": {"owner": "Admin"}, "after": {"owner": "Member"}},
        )
    ]
    assert (new[0]["actor_id"], new[0]["actor_role"]) == (owner.id, "owner")


def test_a_transfer_never_gives_the_new_owner_the_actors_name(team):
    """A new owner whose profile holds only the start of their email is still named as themselves."""
    ws, owner, sam = team.workspace, team.admin, team.member
    member = owner.membership_in(ws, sam)["id"]
    succeeded(lambda: owner.members("set-role", ws, memberId=member, role="security_admin"))
    sql(
        "update public.profiles set display_name = split_part("
        f"(select email from auth.users where id = '{sam.id}'), '@', 1) where id = '{sam.id}';"
    )

    mark = last_id()
    succeeded(lambda: owner.members("transfer-ownership", ws, memberId=member))

    [entry] = written(ws, mark)
    assert entry["actor_name"] == "Admin"
    assert entry["target_label"] == "Member"
    assert entry["details"] == {"before": {"owner": "Admin"}, "after": {"owner": "Member"}}


def move_to(account: str, member: str) -> None:
    sql(f"update public.workspace_memberships set user_id = '{account}' where id = '{member}';")


def relinked(member: str, label: str, before: str, after: str) -> tuple:
    return (
        "member.account_relinked",
        "member",
        member,
        label,
        {"before": {"account_id": before}, "after": {"account_id": after}},
    )


def test_a_membership_that_moves_to_another_account_on_sign_in(team, person):
    """An account recreated for the same email takes over the membership: both IDs are kept."""
    ws, sam = team.workspace, team.member
    old = person("Old")
    member = team.admin.membership_in(ws, sam)["id"]
    move_to(old.id, member)

    _, new = recorded(ws, lambda: sam.members("list-workspaces"), memberships(ws))

    assert brief(new) == [relinked(member, "Member", old.id, sam.id)]
    assert (new[0]["actor_id"], new[0]["actor_role"]) == (sam.id, None)
    assert_absent(new, sam.email)
    unrecorded(ws, lambda: sam.members("list-workspaces"))


def test_a_membership_that_moves_to_another_account_when_enabled(team, person):
    ws, owner, sam = team.workspace, team.admin, team.member
    old = person("Old")
    member = owner.membership_in(ws, sam)["id"]
    succeeded(lambda: owner.members("set-status", ws, memberId=member, status="disabled"))
    move_to(old.id, member)

    _, new = recorded(
        ws,
        lambda: owner.members("set-status", ws, memberId=member, status="active"),
        memberships(ws),
    )

    assert sorted(brief(new)) == sorted(
        [
            ("member.enabled", "member", member, "Member", status("disabled", "active")),
            relinked(member, "Member", old.id, sam.id),
        ]
    )


def test_renaming_yourself_is_recorded_in_each_workspace_you_are_active_in(team, person):
    ws, sam = team.workspace, team.member
    member = team.admin.membership_in(ws, sam)["id"]
    second = sam.new_workspace("Second")
    owner = person("Olive")
    third = owner.new_workspace("Third")
    succeeded(lambda: sam.join(owner.join_code(third)["code"]))
    disabled = owner.membership_in(third, sam)["id"]
    succeeded(lambda: owner.members("set-status", third, memberId=disabled, status="disabled"))

    def name():
        return sql(f"select raw_user_meta_data from auth.users where id = '{sam.id}';")

    before = name()
    mark = last_id()
    with unwritable(f"new.workspace_id = '{ws}'"):
        refused(lambda: sam.patch("/auth/me", json={"name": "Samuel"}))
    assert name() == before
    assert written(ws, mark) == [] and written(second, mark) == []

    succeeded(lambda: sam.patch("/auth/me", json={"name": "Samuel"}))

    change = {"before": {"name": "Member"}, "after": {"name": "Samuel"}}
    [first] = written(ws, mark)
    assert brief([first]) == [("member.renamed", "member", member, "Samuel", change)]
    assert (first["actor_kind"], first["actor_id"], first["actor_role"]) == (
        "user",
        sam.id,
        "reviewer",
    )
    assert [(e["action"], e["details"]) for e in written(second, mark)] == [
        ("member.renamed", change)
    ]
    assert written(third, mark) == []
    unrecorded(ws, lambda: sam.patch("/auth/me", json={"name": "Samuel"}))


def test_an_account_without_a_name_is_never_named_from_its_email(team):
    ws, sam = team.workspace, team.member
    mark = last_id()

    sql(f"update auth.users set raw_user_meta_data = '{{}}' where id = '{sam.id}';")

    [entry] = written(ws, mark)
    assert entry["details"] == {"before": {"name": "Member"}, "after": {"name": "Unnamed member"}}
    assert entry["target_label"] == "Unnamed member"
    assert_absent([entry], sam.email.split("@")[0])


def test_deleting_an_account_writes_no_false_changes(team, stack):
    """Columns that point at the account are set to null; that is not an edit."""
    ws, owner, sam = team.workspace, team.admin, team.member
    member = owner.membership_in(ws, sam)["id"]
    first_owner = owner.membership_in(ws, owner)["id"]
    succeeded(lambda: owner.members("set-role", ws, memberId=member, role="security_admin"))
    succeeded(lambda: owner.members("transfer-ownership", ws, memberId=member))
    sam.policy(ws, labels=["Access"])
    sam.join_code(ws)
    succeeded(lambda: sam.post("/api-keys", ws, json={"name": "CI"}))
    succeeded(
        lambda: sam.put(
            f"/workspaces/{ws}/scan-review-settings", json={"allow_self_approval": True}
        )
    )
    change_first_rule(sam, ws)
    succeeded(lambda: sam.members("transfer-ownership", ws, memberId=first_owner))
    mark = last_id()

    removed = httpx.delete(
        f"{stack.url}/auth/v1/admin/users/{sam.id}",
        headers={"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"},
        timeout=20,
    )

    assert removed.is_success, removed.text
    assert actions(written(ws, mark)) == ["member.removed"]


# --- Join codes and API keys ---------------------------------------------------------------


def test_join_codes(team):
    ws, owner = team.workspace, team.admin

    def codes():
        return rows("workspace_join_codes", ws)

    response, new = recorded(
        ws, lambda: owner.members("create-join-code", ws, expiresInDays=7), codes
    )
    code = response.json()["joinCode"]
    [(action, kind, target, label, details)] = brief(new)
    assert (action, kind, target, label) == ("join_code.created", "join_code", code["id"], "")
    assert details.keys() == {"expires_at"}
    assert instant(details["expires_at"]) == instant(code["expires_at"])

    response, revealed = recorded(
        ws, lambda: owner.members("reveal-join-code", ws, codeId=code["id"]), codes
    )
    assert response.json()["code"] == code["code"]
    assert brief(revealed) == [("join_code.revealed", "join_code", code["id"], "", {})]

    revoke = lambda: owner.members("revoke-join-code", ws, codeId=code["id"])  # noqa: E731
    _, revoked = recorded(ws, revoke, codes)
    assert brief(revoked) == [("join_code.revoked", "join_code", code["id"], "", {})]
    mark = last_id()
    assert revoke().status_code == 404
    assert written(ws, mark) == []
    stored = sql(f"select code_hash from public.workspace_join_codes where id = '{code['id']}';")
    assert_absent(new + revealed + revoked, code["code"], "PD-", stored)


def test_api_keys(team):
    ws, owner = team.workspace, team.admin

    def keys():
        return rows("api_keys", ws)

    body = {"name": "CI", "scopes": ["policies:read"], "expiresInDays": 30}
    response, new = recorded(ws, lambda: owner.post("/api-keys", ws, json=body), keys)
    [row] = keys()
    [(action, kind, target, label, details)] = brief(new)
    assert (action, kind, target, label) == ("api_key.created", "api_key", row["id"], "CI")
    assert details.keys() == {"scopes", "scopes_total", "expires_at"}
    assert (details["scopes"], details["scopes_total"]) == (["policies:read"], 1)
    assert instant(details["expires_at"]) == instant(row["expires_at"])
    secret = next(value for value in _strings(response.json()) if value.startswith(row["prefix"]))

    revoke = lambda: owner.post(f"/api-keys/{row['id']}/revoke", ws)  # noqa: E731
    _, revoked = recorded(ws, revoke, keys)
    assert brief(revoked) == [("api_key.revoked", "api_key", row["id"], "CI", details)]
    unrecorded(ws, revoke)
    assert_absent(new + revoked, secret, row["prefix"], row["key_hash"])


def test_keys_and_codes_are_only_watched_for_the_columns_that_matter():
    """Stamping "last used" on a key, or the like, does not reach the capture functions."""
    watched = sql(
        "select string_agg(found.tgname || ':' || found.columns, ',' order by found.tgname) from ("
        "select trigger.tgname, coalesce((select string_agg(attribute.attname, '+') "
        "from pg_catalog.pg_attribute as attribute where attribute.attrelid = trigger.tgrelid "
        "and attribute.attnum = any(trigger.tgattr::int2[])), 'every column') as columns "
        "from pg_catalog.pg_trigger as trigger where trigger.tgname in "
        "('audit_capture_api_keys', 'audit_capture_join_codes')) as found;"
    )

    assert watched == "audit_capture_api_keys:revoked_at,audit_capture_join_codes:revoked_at"


def _strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)


# --- Workspace settings --------------------------------------------------------------------


def change_first_rule(owner, ws: str) -> None:
    rules = owner.get(f"/workspaces/{ws}/notification-rules").json()["rules"]
    sent = [{key: rule[key] for key in ("type", "enabled", "roles")} for rule in rules]
    sent[0] = {**sent[0], "enabled": False}
    succeeded(lambda: owner.put(f"/workspaces/{ws}/notification-rules", json={"rules": sent}))


def test_renaming_the_workspace_and_changing_its_banner(team, db):
    ws, owner = team.workspace, team.admin

    def state():
        return rows("workspaces", ws, "id")

    rename = lambda: owner.members("update-workspace", ws, name="Platform")  # noqa: E731
    _, new = recorded(ws, rename, state)
    assert brief(new) == [
        (
            "workspace.renamed",
            "workspace",
            ws,
            "Platform",
            {"before": {"name": "Team"}, "after": {"name": "Platform"}},
        )
    ]
    unrecorded(ws, rename)

    banner = [("workspace.banner_changed", "workspace", ws, "Platform", {})]
    upload = lambda: owner.post(  # noqa: E731
        f"/workspaces/{ws}/banner", files={"file": ("b.png", PNG_1PX, "image/png")}
    )
    _, new = recorded(ws, upload, state)
    assert brief(new) == banner
    # The placeholder column alone is not a change of banner.
    placeholder = {"banner_placeholder": "data:image/webp;base64,AAAA"}
    unrecorded(ws, lambda: db.update("workspaces", placeholder, id=ws))
    remove = lambda: owner.delete(f"/workspaces/{ws}/banner")  # noqa: E731
    _, new = recorded(ws, remove, state)
    assert brief(new) == banner
    unrecorded(ws, remove)


def test_allowing_self_approval(team):
    ws, owner = team.workspace, team.admin

    def state():
        return rows("scan_review_settings", ws)

    def put(value):
        return lambda: owner.put(
            f"/workspaces/{ws}/scan-review-settings", json={"allow_self_approval": value}
        )

    # Off is the default, so saving it changes nothing.
    unrecorded(ws, put(False))
    _, new = recorded(ws, put(True), state)
    assert brief(new) == [
        (
            "workspace.self_approval_changed",
            "workspace",
            ws,
            "Team",
            {"before": {"enabled": False}, "after": {"enabled": True}},
        )
    ]
    unrecorded(ws, put(True))
    _, new = recorded(ws, put(False), state)
    assert new[0]["details"] == {"before": {"enabled": True}, "after": {"enabled": False}}


def test_notification_rules(team):
    ws, owner = team.workspace, team.admin
    path = f"/workspaces/{ws}/notification-rules"
    rules = owner.get(path).json()["rules"]
    sent = [{key: rule[key] for key in ("type", "enabled", "roles")} for rule in rules]

    def put(value):
        return lambda: owner.put(path, json={"rules": value})

    def state():
        return rows("workspace_notification_rules", ws)

    # The defaults, saved as they are.
    unrecorded(ws, put(sent))
    changed = [{**rule, "enabled": False} for rule in sent[:2]] + sent[2:]
    _, new = recorded(ws, put(changed), state)
    assert brief(new) == [("workspace.notification_rules_changed", "workspace", ws, "Team", {})]
    unrecorded(ws, put(changed))
    _, new = recorded(ws, put(sent), state)
    assert actions(new) == ["workspace.notification_rules_changed"]


def test_rows_deleted_without_their_workspace_are_recorded_in_it(team):
    """No route deletes these rows, so the database owner does: each entry must reach the right
    workspace, or the cascade's skip would silently drop it."""
    ws, owner = team.workspace, team.admin
    owner.join_code(ws)
    succeeded(lambda: owner.post("/api-keys", ws, json={"name": "CI"}))
    succeeded(
        lambda: owner.put(
            f"/workspaces/{ws}/scan-review-settings", json={"allow_self_approval": True}
        )
    )
    change_first_rule(owner, ws)
    mark = last_id()

    for table in ("api_keys", "scan_review_settings", "workspace_notification_rules"):
        sql(f"delete from public.{table} where workspace_id = '{ws}';")
    sql(f"delete from public.workspace_join_codes where workspace_id = '{ws}';")

    assert actions(written(ws, mark)) == [
        "api_key.revoked",
        "workspace.self_approval_changed",
        "workspace.notification_rules_changed",
        # The team's own code and the one made above.
        "join_code.revoked",
        "join_code.revoked",
    ]


def test_deleting_a_workspace_leaves_one_entry(team):
    ws, owner = team.workspace, team.admin
    owner.policy(ws, labels=["Access"])
    succeeded(lambda: owner.post("/api-keys", ws, json={"name": "CI"}))
    succeeded(
        lambda: owner.put(
            f"/workspaces/{ws}/scan-review-settings", json={"allow_self_approval": True}
        )
    )
    change_first_rule(owner, ws)

    def state():
        return [
            rows(table, ws)
            for table in (
                "policies",
                "policy_labels",
                "workspace_memberships",
                "workspace_join_codes",
                "api_keys",
                "workspace_notification_rules",
                "scan_review_settings",
            )
        ]

    assert all(state())
    _, new = recorded(ws, lambda: owner.members("delete-workspace", ws), state)

    deleted_entries = [row for row in new if row["action"] == "workspace.deleted"]
    assert len(deleted_entries) == 1
    assert (
        deleted_entries[0]["target_type"],
        deleted_entries[0]["target_id"],
        deleted_entries[0]["target_label"],
    ) == ("workspace", ws, "Team")
    assert (deleted_entries[0]["actor_id"], deleted_entries[0]["actor_role"]) == (owner.id, "owner")
    assert deleted_entries[0]["details"]["revoked_api_keys"] >= 1
    assert deleted_entries[0]["details"]["revoked_join_codes"] >= 1
