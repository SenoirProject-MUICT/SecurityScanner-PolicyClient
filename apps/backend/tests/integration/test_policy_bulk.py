from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from policydesk_api.repositories import policies
from tests.integration.test_audit_capture_workspace import last_id, rows, unwritable, written
from tests.integration.test_audit_log import sql
from tests.integration.test_policy_review import history, promote


def bulk(person, ws, action, *policies, check_revision=False):
    items = [{"id": p["id"]} for p in policies]
    if action == "delete" or check_revision:
        for item, policy in zip(items, policies, strict=True):
            item["updatedAt"] = policy["updatedAt"]
    return person.post("/policies/bulk", ws, json={"action": action, "items": items})


def results(response):
    assert response.status_code == 200, response.text
    return [item["result"] for item in response.json()]


def test_switch_by_role_and_workspace(team):
    owner, ws = team.admin, team.workspace
    other = owner.policy(owner.new_workspace())
    active = owner.policy(ws)
    draft = owner.policy(ws, status="draft")
    missing = dict(other, id=str(uuid4()))
    assert bulk(team.member, ws, "deactivate", active).status_code == 403
    promote(team)
    mark = last_id()
    response = bulk(team.member, ws, "deactivate", draft, other, active, missing)
    assert results(response) == ["not_approved", "not_found", "changed", "not_found"]
    assert [r["id"] for r in response.json()] == [p["id"] for p in (draft, other, active, missing)]
    assert results(bulk(owner, ws, "deactivate", active)) == ["unchanged"]
    assert results(bulk(owner, ws, "activate", active, draft)) == ["changed", "not_approved"]
    assert history(owner, ws, active)[-2:] == ["deactivated", "reactivated"]
    assert [(e["target_id"], e["action"], e["actor_id"]) for e in written(ws, mark)] == [
        (active["id"], "policy.turned_off", team.member.id),
        (active["id"], "policy.turned_on", owner.id),
    ]


def test_delete_checks_revision_and_rolls_back_only_the_failed_item(team):
    owner, ws = team.admin, team.workspace
    other_ws = owner.new_workspace()
    foreign = owner.policy(other_ws)
    missing = dict(foreign, id=str(uuid4()))
    stale, refused, ok = [owner.policy(ws, name=name) for name in ("Old", "Blocked", "Removed")]
    assert results(bulk(owner, ws, "deactivate", stale)) == ["changed"]
    mark = last_id()
    with unwritable(f"new.target_id = '{refused['id']}'"):
        assert results(bulk(owner, ws, "delete", stale, refused, ok, foreign, missing)) == [
            "changed_since_read",
            "failed",
            "changed",
            "not_found",
            "not_found",
        ]
    assert [r["id"] for r in rows("policies", other_ws)] == [foreign["id"]]
    assert {r["id"] for r in rows("policies", ws)} == {stale["id"], refused["id"]}
    assert [(e["target_id"], e["action"]) for e in written(ws, mark)] == [
        (ok["id"], "policy.deleted")
    ]


def test_overlapping_reverse_order_requests_change_each_policy_once(team):
    owner, ws = team.admin, team.workspace
    pair = [owner.policy(ws, name=name) for name in ("First", "Second")]
    mark = last_id()
    with ThreadPoolExecutor(2) as pool:
        calls = [pool.submit(bulk, owner, ws, "deactivate", *order) for order in (pair, pair[::-1])]
        outcomes = [result for call in calls for result in results(call.result())]
    assert sorted(outcomes) == ["changed", "changed", "unchanged", "unchanged"]
    assert sorted(e["target_id"] for e in written(ws, mark)) == sorted(p["id"] for p in pair)


def test_delete_rechecks_revision_after_the_api_read(team, monkeypatch):
    owner, ws = team.admin, team.workspace
    policy = owner.policy(ws)
    apply = policies.apply_policy_changes

    def change_before_lock(*args):
        sql(
            f"update public.policies set updated_at = clock_timestamp() where id = '{policy['id']}';"
        )
        return apply(*args)

    monkeypatch.setattr(policies, "apply_policy_changes", change_before_lock)
    assert results(bulk(owner, ws, "delete", policy)) == ["changed_since_read"]
    assert [row["id"] for row in rows("policies", ws)] == [policy["id"]]


def test_switch_rechecks_supplied_revision_after_concurrent_switch(team, monkeypatch):
    owner, ws = team.admin, team.workspace
    policy = owner.policy(ws)
    apply = policies.apply_policy_changes

    def switch_before_lock(*args):
        response = owner.patch(f"/policies/{policy['id']}/status", ws, json={"status": "inactive"})
        assert response.status_code == 200, response.text
        return apply(*args)

    monkeypatch.setattr(policies, "apply_policy_changes", switch_before_lock)
    assert results(bulk(owner, ws, "deactivate", policy, check_revision=True)) == [
        "changed_since_read"
    ]
