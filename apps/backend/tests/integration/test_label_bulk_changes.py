"""Deleting a label in use, merging two and choosing a label's policies: through the API, through
the database, and when they meet a policy save or each other."""

import subprocess
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest

from tests.integration.test_delete_history import held
from tests.integration.test_disconnected_repositories import psql_command
from tests.integration.test_label_only_changes import actions, approved, body, library, row
from tests.integration.test_scanner_policies import https, make_key, scanner  # noqa: F401

CHANGES = ["merge", "delete", "choose"]


def label(db, team, name: str) -> dict:
    found = db.select("policy_labels", workspace_id=team.workspace, name=name)
    assert found, name
    return found[0]


def names(db, team) -> list[str]:
    return sorted(row["name"] for row in db.select("policy_labels", workspace_id=team.workspace))


def draft(team, *labels: str, name: str = "Draft") -> dict:
    return team.admin.policy(team.workspace, name=name, status="draft", labels=list(labels))


def delete(person, team, found: dict, **params):
    return person.delete(f"/labels/{found['id']}", team.workspace, params=params)


def merge(person, team, source: dict, target: dict):
    return person.post(
        f"/labels/{source['id']}/merge", team.workspace, json={"targetId": target["id"]}
    )


def choose(person, team, found: dict, add=(), remove=()):
    return person.post(
        f"/labels/{found['id']}/policies",
        team.workspace,
        json={"add": [policy["id"] for policy in add], "remove": [p["id"] for p in remove]},
    )


def assert_one_history_line(db, team, policy: dict, note: str) -> None:
    lines = db.select("policy_approval_events", policy_id=policy["id"], action="labels_changed")
    assert [(line["actor_name"], line["actor_id"], line["note"]) for line in lines] == [
        ("Admin", team.admin.id, note)
    ]


def state(db, policy: dict) -> tuple:
    stored = row(db, policy)
    return stored["status"], stored["version"], stored["submitted_by"]


# --- delete a label in use -------------------------------------------------------------------


def test_a_label_in_use_is_deleted_only_with_the_option(team, db):
    live = approved(team, labels=["auth"])
    unfinished = draft(team, "Auth", "soc2")
    other = draft(team, "soc2", name="Other")
    auth = label(db, team, "auth")
    before = [state(db, policy) for policy in (live, unfinished, other)]

    refused = delete(team.admin, team, auth)

    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == (
        "This label is used by 2 policies. Remove it from those policies first."
    )
    assert row(db, live)["labels"] == ["auth"]
    assert "auth" in names(db, team)

    removed = delete(team.admin, team, auth, remove_from_policies=True)

    assert removed.status_code == 204, removed.text
    assert "auth" not in [name.lower() for name in names(db, team)]
    assert [row(db, policy)["labels"] for policy in (live, unfinished, other)] == [
        [],
        ["soc2"],
        ["soc2"],
    ]
    assert [state(db, policy) for policy in (live, unfinished, other)] == before
    assert_one_history_line(db, team, live, "Before: auth. After: none.")
    assert_one_history_line(db, team, unfinished, "Before: Auth, soc2. After: soc2.")
    assert "labels_changed" not in actions(db, other)


@pytest.mark.parametrize("option", [{}, {"remove_from_policies": True}], ids=["plain", "remove"])
def test_an_unused_label_is_deleted_either_way(team, db, option):
    library(team, "spare")
    spare = label(db, team, "spare")

    assert delete(team.admin, team, spare, **option).status_code == 204
    assert names(db, team) == []
    assert delete(team.admin, team, spare, **option).status_code == 404


# --- merge -----------------------------------------------------------------------------------


def test_a_merge_keeps_the_target_the_label_order_and_the_approvals(team, db):
    team.admin.review(team.workspace, True)
    team.admin.post("/labels", team.workspace, json={"name": "gdpr"})
    team.admin.post(
        "/labels",
        team.workspace,
        json={"name": "privacy", "color": "purple", "description": "Personal data."},
    )
    library(team, "auth")
    live = approved(team, labels=["gdpr", "auth"])
    waiting = team.admin.policy(team.workspace, name="Waiting", labels=["privacy", "gdpr"])
    refused = team.admin.policy(team.workspace, name="Refused", labels=["gdpr", "auth", "privacy"])
    rejected = team.admin.post(
        f"/policies/{refused['id']}/reject",
        team.workspace,
        json={"expectedVersion": 1, "note": "Not yet"},
    )
    assert rejected.status_code == 200, rejected.text
    already = draft(team, "privacy", name="Already")
    policies = (live, waiting, refused, already)
    before = [state(db, policy) for policy in policies]
    target = label(db, team, "privacy")

    response = merge(team.admin, team, label(db, team, "gdpr"), target)

    assert response.status_code == 200, response.text
    answer = response.json()
    assert answer["updatedCount"] == 3
    assert (answer["label"]["id"], answer["label"]["name"]) == (target["id"], "privacy")
    assert (answer["label"]["color"], answer["label"]["description"]) == (
        "purple",
        "Personal data.",
    )
    assert names(db, team) == ["auth", "pci", "privacy", "soc2"]
    assert [row(db, policy)["labels"] for policy in policies] == [
        ["privacy", "auth"],
        ["privacy"],
        ["privacy", "auth"],
        ["privacy"],
    ]
    assert [state(db, policy) for policy in policies] == before
    assert_one_history_line(db, team, live, "Before: gdpr, auth. After: privacy, auth.")
    assert_one_history_line(db, team, waiting, "Before: privacy, gdpr. After: privacy.")
    assert "labels_changed" not in actions(db, already)


def test_a_label_cannot_be_merged_into_itself(team, db):
    library(team, "auth")
    auth = label(db, team, "auth")

    response = merge(team.admin, team, auth, auth)

    assert response.status_code == 422, response.text
    assert names(db, team) == ["auth"]


# --- choose policies -------------------------------------------------------------------------


def test_choosing_policies_adds_and_removes_and_can_be_repeated(team, db):
    live = approved(team, labels=["auth"])
    holder = draft(team, "pci", "soc2", name="Holder")
    untouched = draft(team, "pci", name="Untouched")
    soc2 = label(db, team, "soc2")
    before = [state(db, policy) for policy in (live, holder)]

    first = choose(team.admin, team, soc2, add=[live, untouched], remove=[holder])

    assert first.status_code == 200, first.text
    assert (first.json()["updatedCount"], first.json()["skippedPolicyIds"]) == (3, [])
    assert first.json()["label"]["id"] == soc2["id"]
    assert [row(db, policy)["labels"] for policy in (live, holder, untouched)] == [
        ["auth", "soc2"],
        ["pci"],
        ["pci", "soc2"],
    ]
    assert [state(db, policy) for policy in (live, holder)] == before
    assert_one_history_line(db, team, live, "Before: auth. After: auth, soc2.")

    again = choose(team.admin, team, soc2, add=[live, untouched], remove=[holder])

    assert again.status_code == 200, again.text
    assert again.json()["updatedCount"] == 0
    assert_one_history_line(db, team, live, "Before: auth. After: auth, soc2.")


def test_a_full_policy_is_skipped_and_reported(team, db):
    library(team, "extra")
    full = draft(team, *[f"label-{index:02}" for index in range(50)], name="Full")
    open_policy = draft(team, name="Open")

    response = choose(team.admin, team, label(db, team, "extra"), add=[full, open_policy])

    assert response.status_code == 200, response.text
    assert response.json()["updatedCount"] == 1
    assert response.json()["skippedPolicyIds"] == [full["id"]]
    assert len(row(db, full)["labels"]) == 50
    assert "labels_changed" not in actions(db, full)


def test_more_than_200_policies_at_once_are_refused(team, db):
    library(team, "extra")

    response = choose(
        team.admin, team, label(db, team, "extra"), add=[{"id": str(uuid4())} for _ in range(201)]
    )

    assert response.status_code == 422, response.text


# --- other workspaces and keys ---------------------------------------------------------------


def test_another_workspaces_label_or_policy_is_refused_and_nothing_changes(team, person, db):
    library(team, "auth", "soc2")
    mine = draft(team, "auth")
    outsider = person("Outsider")
    theirs = outsider.new_workspace()
    foreign = outsider.post("/labels", theirs, json={"name": "secret"}).json()
    foreign_policy = outsider.policy(theirs, status="draft", labels=["secret"])
    auth, soc2 = label(db, team, "auth"), label(db, team, "soc2")

    answers = [
        delete(team.admin, team, foreign, remove_from_policies=True),
        merge(team.admin, team, foreign, auth),
        merge(team.admin, team, auth, foreign),
        choose(team.admin, team, foreign, add=[mine]),
    ]
    with_their_policy = choose(team.admin, team, soc2, add=[mine, foreign_policy])
    taking_from_theirs = choose(team.admin, team, soc2, remove=[foreign_policy])
    unknown = choose(team.admin, team, soc2, add=[{"id": str(uuid4())}])

    assert [answer.status_code for answer in answers] == [404] * 4
    # Someone else's policy answers exactly like one that does not exist.
    for answer in (with_their_policy, taking_from_theirs, unknown):
        assert answer.status_code == 404, answer.text
        assert answer.json() == unknown.json()
    assert row(db, mine)["labels"] == ["auth"]
    assert row(db, foreign_policy)["labels"] == ["secret"]
    assert db.select("policy_labels", id=foreign["id"])[0]["name"] == "secret"


def test_a_key_cannot_reach_the_label_changes(team, db, https):  # noqa: F811
    library(team, "auth", "soc2")
    auth, soc2 = label(db, team, "auth"), label(db, team, "soc2")
    key = make_key(team.admin, team.workspace)["key"]
    headers = {"Authorization": f"Bearer {key}"}
    params = {"workspace_id": team.workspace}
    path = f"/api/v1/labels/{auth['id']}"

    answers = [
        https.delete(path, params={**params, "remove_from_policies": True}, headers=headers),
        https.post(f"{path}/merge", params=params, headers=headers, json={"targetId": soc2["id"]}),
        https.post(f"{path}/policies", params=params, headers=headers, json={"add": []}),
    ]

    assert [answer.status_code for answer in answers] == [401, 401, 401]
    assert names(db, team) == ["auth", "soc2"]


@pytest.mark.parametrize("who", ["admin", "member", "anon"])
def test_nobody_calls_the_label_changes_in_the_database(team, anon, db, who):
    library(team, "auth", "soc2")
    auth, soc2 = label(db, team, "auth"), label(db, team, "soc2")
    holder = {"admin": lambda: team.admin.rest, "member": lambda: team.member.rest}.get(
        who, lambda: anon
    )()
    common = {"p_workspace_id": team.workspace, "p_actor_id": None, "p_actor_name": "Forged"}
    calls = {
        "delete_policy_label": {**common, "p_label_id": auth["id"], "p_remove_from_policies": True},
        "merge_policy_labels": {**common, "p_label_id": auth["id"], "p_target_id": soc2["id"]},
        "set_policy_label_policies": {
            **common,
            "p_label_id": auth["id"],
            "p_add": [],
            "p_remove": [],
        },
        "create_policy_with_labels": {
            "p_policy": {"workspace_id": team.workspace, "name": "Forged"},
            "p_required_labels": [],
        },
    }

    for function, values in calls.items():
        called = holder.rpc(function, values)
        assert called.status_code in (401, 403, 404), f"{function}: {called.text}"
    assert names(db, team) == ["auth", "soc2"]


# --- all or nothing --------------------------------------------------------------------------


def _sql(statements: str) -> None:
    subprocess.run(
        [*psql_command(), "-qtA", "-v", "ON_ERROR_STOP=1"],
        input=statements,
        capture_output=True,
        text=True,
        check=True,
    )


@pytest.mark.parametrize("change", CHANGES)
def test_a_failure_halfway_changes_nothing(team, db, change):
    library(team, "auth", "soc2")
    policies = [draft(team, "auth", name=name) for name in ("One", "Refuses", "Three")]
    auth, soc2 = label(db, team, "auth"), label(db, team, "soc2")
    refuse = f"refuse_{team.workspace.replace('-', '')}"
    _sql(
        f"create function public.{refuse}() returns trigger language plpgsql as "
        "$f$ begin raise exception 'halfway'; end $f$;\n"
        f"create trigger {refuse} before update on public.policies for each row "
        f"when (new.workspace_id = '{team.workspace}' and new.name = 'Refuses') "
        f"execute function public.{refuse}();"
    )
    try:
        if change == "merge":
            response = merge(team.admin, team, auth, soc2)
        elif change == "delete":
            response = delete(team.admin, team, auth, remove_from_policies=True)
        else:
            response = choose(team.admin, team, soc2, add=policies)
    finally:
        _sql(f"drop trigger {refuse} on public.policies;\ndrop function public.{refuse}();")

    assert response.status_code == 500, response.text
    assert names(db, team) == ["auth", "soc2"]
    for policy in policies:
        assert row(db, policy)["labels"] == ["auth"]
        assert "labels_changed" not in actions(db, policy)


# --- meeting each other ----------------------------------------------------------------------


def _during(statements: str, action):
    """Runs the action while another change holds its locks, then lets that change commit."""
    with ThreadPoolExecutor(1) as pool:
        with held(statements):
            answer = pool.submit(action)
            with pytest.raises(TimeoutError):
                answer.result(timeout=2)
        return answer.result(timeout=30)


def _rename(team, source: dict, name: str) -> str:
    return (
        f"select id from public.update_policy_label('{team.workspace}', '{source['id']}', "
        f"'{name}');"
    )


def _merge(team, source: dict, target: dict) -> str:
    return (
        "select updated_count from public.merge_policy_labels("
        f"'{team.workspace}', '{source['id']}', '{target['id']}', null, 'Colleague');"
    )


def _delete(team, source: dict) -> str:
    return (
        "select deleted from public.delete_policy_label("
        f"'{team.workspace}', '{source['id']}', true, null, 'Colleague');"
    )


@pytest.mark.parametrize("write", ["create", "full-save", "editor-save", "approved-save"])
@pytest.mark.parametrize("change", ["rename", "merge", "delete"])
def test_a_save_that_adds_a_label_which_just_disappeared_saves_nothing(team, db, change, write):
    library(team, "gdpr", "privacy")
    gdpr, privacy = label(db, team, "gdpr"), label(db, team, "privacy")
    if write == "approved-save":
        policy = approved(team, labels=["auth"])
    else:
        policy = draft(team, "auth")
    statements = {
        "rename": lambda: _rename(team, gdpr, "legal"),
        "merge": lambda: _merge(team, gdpr, privacy),
        "delete": lambda: _delete(team, gdpr),
    }[change]()
    added = ["auth", "gdpr"]

    def act():
        if write == "create":
            return team.admin.post(
                "/policies", team.workspace, json={"name": "New", "labels": added}
            )
        sent = body(policy, labels=added, description="Changed")
        if write == "full-save":
            del sent["baseLabels"]
            sent["status"] = "draft"
        elif write == "editor-save":
            sent["status"] = "draft"
        else:
            sent["description"] = policy["description"]
        return team.admin.put(f"/policies/{policy['id']}", team.workspace, json=sent)

    before = row(db, policy)

    response = _during(statements, act)

    assert response.status_code == 409, response.text
    assert response.json()["detail"]["reason"] == "label_changed"
    assert "gdpr" not in names(db, team)
    assert row(db, policy) == before
    assert db.select("policies", workspace_id=team.workspace, name="New") == []


def test_a_new_policy_creates_new_names_and_an_update_does_not(team, db):
    library(team, "soc2")

    created = team.admin.post(
        "/policies",
        team.workspace,
        json={"name": "New", "labels": ["soc2", "fresh"], "pickedLabels": ["soc2"]},
    )

    assert created.status_code == 201, created.text
    assert names(db, team) == ["fresh", "soc2"]

    sent = body(created.json(), labels=["soc2", "fresh", "newer"])
    del sent["baseLabels"]
    sent["status"] = "draft"
    refused = team.admin.put(f"/policies/{created.json()['id']}", team.workspace, json=sent)

    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"]["reason"] == "label_changed"
    assert names(db, team) == ["fresh", "soc2"]
    assert row(db, created.json())["labels"] == ["soc2", "fresh"]


@pytest.mark.parametrize("change", ["rename", "delete", "merge"])
def test_a_label_picked_before_it_disappeared_does_not_come_back(team, db, change):
    library(team, "gdpr", "privacy")
    gdpr, privacy = label(db, team, "gdpr"), label(db, team, "privacy")
    if change == "rename":
        team.admin.patch(f"/labels/{gdpr['id']}", team.workspace, json={"name": "legal"})
    elif change == "delete":
        assert delete(team.admin, team, gdpr).status_code == 204
    else:
        assert merge(team.admin, team, gdpr, privacy).status_code == 200
    before = names(db, team)

    response = team.admin.post(
        "/policies",
        team.workspace,
        json={"name": "New", "labels": ["gdpr"], "pickedLabels": ["gdpr"]},
    )

    assert response.status_code == 409, response.text
    assert response.json()["detail"]["reason"] == "label_changed"
    assert names(db, team) == before
    assert db.select("policies", workspace_id=team.workspace, name="New") == []


def test_every_field_of_a_new_policy_with_a_library_label_is_stored(team, db):
    team.admin.review(team.workspace, True)
    library(team, "soc2")
    sent = {
        "name": "Every field",
        "description": "All of them",
        "labels": ["soc2"],
        "pickedLabels": ["soc2"],
        "severity": "high",
        "status": "active",
        "effectiveFrom": "2026-01-01",
        "effectiveUntil": "2099-01-01",
    }

    response = team.admin.post("/policies", team.workspace, json=sent)

    assert response.status_code == 201, response.text
    stored = row(db, response.json())
    assert {
        key: stored[key]
        for key in (
            "workspace_id",
            "owner_id",
            "created_by",
            "name",
            "description",
            "labels",
            "severity",
            "status",
            "version",
            "effective_from",
            "effective_until",
            "submitted_by",
        )
    } == {
        "workspace_id": team.workspace,
        "owner_id": team.admin.id,
        "created_by": "Admin",
        "name": "Every field",
        "description": "All of them",
        "labels": ["soc2"],
        "severity": "high",
        "status": "pending",
        "version": 1,
        "effective_from": "2026-01-01",
        "effective_until": "2099-01-01",
        "submitted_by": team.admin.id,
    }
    assert stored["submitted_at"]


@pytest.mark.parametrize("option", [{}, {"remove_from_policies": True}], ids=["plain", "remove"])
def test_a_delete_waits_for_a_save_that_is_adding_the_label(team, db, option):
    policy = approved(team, labels=["auth"])
    pci = label(db, team, "pci")
    save = (
        f"select id from public.update_policy_labels('{policy['id']}', '{team.workspace}', 1, "
        f"array['auth'], array['auth', 'pci'], '{team.admin.id}', 'Admin', array['pci']);"
    )

    response = _during(save, lambda: delete(team.admin, team, pci, **option))

    if option:
        assert response.status_code == 204, response.text
        assert row(db, policy)["labels"] == ["auth"]
        assert "pci" not in names(db, team)
    else:
        assert response.status_code == 409, response.text
        assert row(db, policy)["labels"] == ["auth", "pci"]
        assert "pci" in names(db, team)


def test_a_merge_that_meets_a_rename_merges_the_renamed_label(team, db):
    library(team, "gdpr", "privacy")
    policy = draft(team, "gdpr")
    gdpr, privacy = label(db, team, "gdpr"), label(db, team, "privacy")

    response = _during(_rename(team, gdpr, "legal"), lambda: merge(team.admin, team, gdpr, privacy))

    assert response.status_code == 200, response.text
    assert row(db, policy)["labels"] == ["privacy"]
    assert names(db, team) == ["privacy"]


def test_a_rename_that_meets_a_merge_finds_the_label_gone(team, db):
    library(team, "gdpr", "privacy")
    policy = draft(team, "gdpr")
    gdpr, privacy = label(db, team, "gdpr"), label(db, team, "privacy")

    response = _during(
        _merge(team, gdpr, privacy),
        lambda: team.admin.patch(f"/labels/{gdpr['id']}", team.workspace, json={"name": "legal"}),
    )

    assert response.status_code == 404, response.text
    assert row(db, policy)["labels"] == ["privacy"]
    assert names(db, team) == ["privacy"]


def test_two_merges_in_opposite_directions_keep_one_label(team, db):
    library(team, "gdpr", "privacy")
    policy = draft(team, "gdpr", "privacy")
    gdpr, privacy = label(db, team, "gdpr"), label(db, team, "privacy")

    second = _during(_merge(team, gdpr, privacy), lambda: merge(team.admin, team, privacy, gdpr))

    assert second.status_code == 404, second.text
    assert row(db, policy)["labels"] == ["privacy"]
    assert names(db, team) == ["privacy"]


def test_two_merges_sent_at_once_answer_and_keep_one_label(team, db):
    library(team, "gdpr", "privacy")
    policy = draft(team, "gdpr", "privacy")
    gdpr, privacy = label(db, team, "gdpr"), label(db, team, "privacy")

    with ThreadPoolExecutor(2) as pool:
        answers = [
            pool.submit(merge, team.admin, team, gdpr, privacy),
            pool.submit(merge, team.admin, team, privacy, gdpr),
        ]
        codes = sorted(answer.result(timeout=60).status_code for answer in answers)

    assert codes == [200, 404]
    assert len(names(db, team)) == 1
    assert row(db, policy)["labels"] == names(db, team)


@pytest.mark.parametrize("change", CHANGES)
def test_a_label_change_waits_for_a_review_setting_change_before_any_policy(team, db, change):
    """Turning review off locks the workspace, then policies. A label change has to take them in
    that order too, or each waits for the other."""
    library(team, "auth", "soc2")
    policy = draft(team, "auth")
    auth, soc2 = label(db, team, "auth"), label(db, team, "soc2")
    action = {
        "merge": lambda: merge(team.admin, team, auth, soc2),
        "delete": lambda: delete(team.admin, team, auth, remove_from_policies=True),
        "choose": lambda: choose(team.admin, team, soc2, add=[policy]),
    }[change]
    session = subprocess.Popen(
        psql_command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )

    def run(statements: str, marker: str) -> None:
        session.stdin.write(f"{statements}\nselect '{marker}';\n")
        session.stdin.flush()
        assert any(line.strip() == marker for line in session.stdout), "the session failed"

    with ThreadPoolExecutor(1) as pool:
        try:
            run(
                "begin;\nselect 1 from public.workspaces "
                f"where id = '{team.workspace}' for update;",
                "workspace-held",
            )
            changing = pool.submit(action)
            with pytest.raises(TimeoutError):
                changing.result(timeout=2)
            run(
                f"update public.policies set updated_at = now() where id = '{policy['id']}';",
                "policy-taken",
            )
        finally:
            session.communicate("commit;\n", timeout=30)
        response = changing.result(timeout=30)

    assert session.returncode == 0
    assert response.status_code in (200, 204), response.text


def test_a_status_change_that_meets_a_rename_does_not_deadlock(team, db):
    """Rejecting locks the policy and then reads the workspace; a label change must not hold the
    workspace in a way that blocks that."""
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace, labels=["auth"])
    auth = label(db, team, "auth")

    response = _during(
        _rename(team, auth, "login"),
        lambda: team.admin.post(
            f"/policies/{policy['id']}/reject",
            team.workspace,
            json={"expectedVersion": 1, "note": "Not yet"},
        ),
    )

    assert response.status_code == 200, response.text
    assert (row(db, policy)["status"], row(db, policy)["labels"]) == ("rejected", ["login"])


# --- the scanner -----------------------------------------------------------------------------


def test_the_scanner_sees_a_merge_and_a_delete_under_a_new_etag(team, db, https):  # noqa: F811
    approved(team, labels=["auth"])
    soc2, auth = label(db, team, "soc2"), label(db, team, "auth")
    key = make_key(team.admin, team.workspace)["key"]
    first = scanner(https, key, team.workspace)

    def next_read(previous, labels):
        response = scanner(
            https, key, team.workspace, headers={"If-None-Match": previous.headers["etag"]}
        )
        assert response.status_code == 200, response.text
        assert response.headers["etag"] != previous.headers["etag"]
        read = response.json()["policies"][0]
        assert (read["labels"], read["version"], read["status"]) == (labels, 1, "active")
        return response

    assert merge(team.admin, team, auth, soc2).status_code == 200
    merged = next_read(first, ["soc2"])
    assert delete(team.admin, team, soc2, remove_from_policies=True).status_code == 204
    next_read(merged, [])
