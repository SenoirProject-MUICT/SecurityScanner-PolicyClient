"""A change to an approved policy's labels, and nothing else, keeps its approval. Everything else
still needs a new one: through the API, through the database, and when two saves land at once."""

import subprocess
from concurrent.futures import ThreadPoolExecutor

import pytest

from policydesk_api.services.policies import MATERIAL_FIELDS
from tests.integration.test_delete_history import held
from tests.integration.test_disconnected_repositories import psql_command
from tests.integration.test_scanner_policies import https, make_key, scanner  # noqa: F401

LABELLED = ["labels_changed"]
# The API's editable fields, as the edit a person makes and the columns it lands in.
CONTENT_EDITS = {
    "name": ({"name": "Passwords, renamed"}, "name", "'Passwords, renamed'"),
    "description": ({"description": "Rotate often"}, "description", "'Rotate often'"),
    "severity": ({"severity": "high"}, "severity", "'high'"),
    "effective_from": ({"effectiveFrom": "2026-01-01"}, "effective_from", "'2026-01-01'"),
    "effective_until": ({"effectiveUntil": "2099-01-01"}, "effective_until", "'2099-01-01'"),
}


def library(team, *names: str) -> None:
    """The editor only adds labels that exist, so the library gets them first."""
    for name in names:
        response = team.admin.post("/labels", team.workspace, json={"name": name})
        assert response.status_code in (201, 409), response.text


def approved(team, review: bool = True, labels=("auth",), **values) -> dict:
    team.admin.review(team.workspace, review)
    library(team, "soc2", "pci")
    policy = team.admin.policy(team.workspace, description="Rule", labels=list(labels), **values)
    if review:
        response = team.admin.post(
            f"/policies/{policy['id']}/approve", team.workspace, json={"expectedVersion": 1}
        )
        assert response.status_code == 200, response.text
        return response.json()
    return policy


def turned_off(team, policy: dict) -> dict:
    response = team.admin.patch(
        f"/policies/{policy['id']}/status", team.workspace, json={"status": "inactive"}
    )
    assert response.status_code == 200, response.text
    return response.json()


def body(policy: dict, **changes) -> dict:
    """What the editor sends for this policy, with these changes."""
    labels = changes.pop("labels", policy["labels"])
    return {
        "name": policy["name"],
        "description": policy["description"],
        "severity": policy["severity"],
        "effectiveFrom": policy["effectiveFrom"],
        "effectiveUntil": policy["effectiveUntil"],
        "status": "active",
        "labels": labels,
        "baseLabels": policy["labels"],
        "expectedVersion": policy["version"],
        **changes,
    }


def save(person, team, policy: dict, **changes):
    return person.put(f"/policies/{policy['id']}", team.workspace, json=body(policy, **changes))


def row(db, policy: dict) -> dict:
    return db.select("policies", id=policy["id"])[0]


def actions(db, policy: dict) -> list[str]:
    events = db.select("policy_approval_events", order="occurred_at", policy_id=policy["id"])
    return [event["action"] for event in events]


def sql(statements: str) -> subprocess.CompletedProcess:
    """Raw SQL as the database owner, in a transaction that is always rolled back."""
    return subprocess.run(
        [*psql_command(), "-qtA"],
        input=f"begin;\n{statements}\nrollback;\n",
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize("review", [True, False], ids=["review-on", "review-off"])
@pytest.mark.parametrize("state", ["active", "inactive"])
def test_a_label_only_save_keeps_the_approval_and_writes_one_history_line(team, db, review, state):
    policy = approved(team, review)
    if state == "inactive":
        policy = turned_off(team, policy)
    before, history = row(db, policy), actions(db, policy)

    response = save(team.admin, team, policy, labels=["auth", "soc2"])

    assert response.status_code == 200, response.text
    saved = response.json()
    assert (saved["version"], saved["status"]) == (1, state)
    assert saved["labels"] == ["auth", "soc2"]
    after = row(db, policy)
    assert after["updated_at"] > before["updated_at"]
    changed = {key for key in after if after[key] != before[key]}
    assert changed == {"labels", "updated_at"}
    assert actions(db, policy) == history + LABELLED
    event = db.select("policy_approval_events", policy_id=policy["id"], action="labels_changed")[0]
    assert (event["actor_name"], event["actor_id"], event["policy_version"]) == (
        "Admin",
        team.admin.id,
        1,
    )


@pytest.mark.parametrize("changes", [{}, {"description": "Mine"}], ids=["labels", "with-text"])
def test_a_list_without_its_base_cannot_undo_someone_elses_label_save(team, db, changes):
    policy = approved(team)
    assert save(team.admin, team, policy, labels=["auth", "pci"]).status_code == 200
    stale = body(policy, **changes)
    del stale["baseLabels"]

    response = team.admin.put(f"/policies/{policy['id']}", team.workspace, json=stale)

    assert response.status_code == 409, response.text
    assert "baseLabels" in response.json()["detail"]
    stored = row(db, policy)
    assert (stored["labels"], stored["description"], stored["status"]) == (
        ["auth", "pci"],
        "Rule",
        "active",
    )


def note_of(db, policy: dict) -> str:
    return db.select("policy_approval_events", policy_id=policy["id"], action="labels_changed")[0][
        "note"
    ]


def test_the_history_line_keeps_the_labels_before_and_after(team, db):
    policy = approved(team)

    save(team.admin, team, policy, labels=["auth", "soc2"])

    assert note_of(db, policy) == "Before: auth. After: auth, soc2."
    history = team.member.get(f"/policies/{policy['id']}/history", team.workspace).json()
    assert history[0]["note"] == "Before: auth. After: auth, soc2."


def test_a_very_long_label_list_still_fits_in_the_note(team):
    policy = approved(team)
    fifty = "array(select repeat('x', 30) || n from generate_series(10, 59) n)"
    result = sql(
        f"update public.policies set labels = {fifty} where id = '{policy['id']}';\n"
        f"update public.policies set labels = '{{}}' where id = '{policy['id']}';\n"
        "select char_length(note) <= 1000, note like 'Before: xxx%…. After: none.' "
        f"from public.policy_approval_events where policy_id = '{policy['id']}' "
        "and action = 'labels_changed' and note like '%After: none.';"
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "t|t"


def test_a_rename_waits_for_a_review_setting_change_before_it_takes_any_policy(team, db):
    """Turning review off locks the workspace, then policies. A rename has to take them in that
    order too, or each waits for the other."""
    team.admin.review(team.workspace, True)
    library(team, "backend")
    policy = team.admin.policy(team.workspace, labels=["backend"])
    label = db.select("policy_labels", workspace_id=team.workspace, name="backend")[0]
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
            rename = pool.submit(
                team.admin.patch,
                f"/labels/{label['id']}",
                team.workspace,
                json={"name": "platform"},
            )
            with pytest.raises(TimeoutError):
                rename.result(timeout=2)
            run(
                f"update public.policies set updated_at = now() where id = '{policy['id']}';",
                "policy-taken",
            )
        finally:
            session.communicate("commit;\n", timeout=30)
        response = rename.result(timeout=30)

    assert session.returncode == 0
    assert response.status_code == 200, response.text
    assert row(db, policy)["labels"] == ["platform"]


def test_removing_every_label_and_saving_nothing(team, db):
    policy = approved(team)

    emptied = save(team.admin, team, policy, labels=[])
    again = save(team.admin, team, emptied.json())

    assert emptied.status_code == again.status_code == 200, again.text
    assert (again.json()["version"], again.json()["status"], again.json()["labels"]) == (
        1,
        "active",
        [],
    )
    assert actions(db, policy).count("labels_changed") == 1


def test_every_editable_field_but_labels_is_covered():
    assert set(MATERIAL_FIELDS) == set(CONTENT_EDITS)


@pytest.mark.parametrize("field", CONTENT_EDITS)
def test_content_mixed_with_a_label_change_needs_approval_again(team, db, field):
    policy = approved(team)

    response = save(team.admin, team, policy, labels=["soc2"], **CONTENT_EDITS[field][0])

    assert response.status_code == 200, response.text
    assert (response.json()["version"], response.json()["status"]) == (2, "pending")
    assert actions(db, policy)[-2:] == ["reopened", "submitted"]
    assert "labels_changed" not in actions(db, policy)


@pytest.mark.parametrize("state", ["active", "inactive"])
def test_saving_a_label_change_as_a_draft_takes_the_policy_back(team, state):
    policy = approved(team)
    if state == "inactive":
        policy = turned_off(team, policy)

    response = save(team.admin, team, policy, labels=["soc2"], status="draft")

    assert response.status_code == 200, response.text
    assert (response.json()["version"], response.json()["status"]) == (2, "draft")


@pytest.mark.parametrize("requested", ["active", "pending"])
def test_a_label_edit_never_approves_an_unapproved_or_rejected_policy(team, requested):
    team.admin.review(team.workspace, True)
    library(team, "soc2")
    draft = team.admin.policy(team.workspace, name="Draft", status="draft", labels=["auth"])
    pending = team.admin.policy(team.workspace, name="Pending", labels=["auth"])
    rejected = team.admin.policy(team.workspace, name="Rejected", labels=["auth"])
    response = team.admin.post(
        f"/policies/{rejected['id']}/reject",
        team.workspace,
        json={"expectedVersion": 1, "note": "No"},
    )
    assert response.status_code == 200, response.text

    for policy in (draft, pending, response.json()):
        saved = save(team.admin, team, policy, labels=["soc2"], status=requested)
        assert saved.status_code == 200, saved.text
        assert saved.json()["status"] == "pending"


def test_labels_of_an_approved_policy_are_for_the_same_people_as_before(team, person):
    policy = approved(team)

    assert save(team.member, team, policy, labels=["soc2"]).status_code == 403
    assert save(person("Stranger"), team, policy, labels=["soc2"]).status_code in (403, 404)


def test_a_stale_version_saves_nothing(team, db):
    old = approved(team)
    newer = save(team.admin, team, old, description="Newer").json()
    team.admin.post(
        f"/policies/{old['id']}/approve", team.workspace, json={"expectedVersion": newer["version"]}
    )

    response = save(team.admin, team, old, labels=["soc2"])

    assert response.status_code == 409, response.text
    assert (row(db, old)["labels"], row(db, old)["description"]) == (["auth"], "Newer")


def _during(statements: str, action):
    """Runs the action while another save holds the policy's row, then lets that save commit."""
    with ThreadPoolExecutor(1) as pool:
        with held(statements):
            answer = pool.submit(action)
            with pytest.raises(TimeoutError):
                answer.result(timeout=2)
        return answer.result(timeout=30)


def _label_save(team, policy: dict, labels: str) -> str:
    return (
        f"select id from public.update_policy_labels('{policy['id']}', '{team.workspace}', 1, "
        f"array['auth'], array[{labels}], '{team.admin.id}', 'Admin');"
    )


@pytest.mark.parametrize(
    "changes",
    [{"labels": ["soc2"]}, {"description": "Mine"}],
    ids=["a-second-label-save", "a-text-save"],
)
def test_a_save_that_meets_a_label_save_loses_neither_change(team, db, changes):
    policy = approved(team)

    response = _during(
        _label_save(team, policy, "'auth', 'pci'"),
        lambda: save(team.admin, team, policy, **changes),
    )

    assert response.status_code == 409, response.text
    stored = row(db, policy)
    assert stored["labels"] == ["auth", "pci"]
    assert (stored["description"], stored["version"], stored["status"]) == ("Rule", 1, "active")


def test_a_label_save_that_meets_a_text_save_does_not_land_on_the_new_text(team, db):
    policy = approved(team)
    text_save = (
        f"select id from public.update_policy_with_version('{policy['id']}', '{team.workspace}', "
        f"array['active'], 1, 2, 'Passwords', 'Changed', array['auth'], null, null, 'pending', "
        f"true, '{team.admin.id}', now(), '{team.admin.id}', 'Admin', null, array['auth']);"
    )

    response = _during(text_save, lambda: save(team.admin, team, policy, labels=["soc2"]))

    assert response.status_code == 409, response.text
    stored = row(db, policy)
    assert (stored["labels"], stored["status"], stored["version"]) == (["auth"], "pending", 2)


def test_two_saves_that_add_labels_insert_them_in_one_order(team):
    policy = approved(team)
    result = sql(
        "create temp table inserted (position serial, name text);\n"
        "create function pg_temp.note() returns trigger language plpgsql as $f$ "
        "begin insert into inserted (name) values (new.name); return null; end $f$;\n"
        "create trigger note after insert on public.policy_labels "
        "for each row execute function pg_temp.note();\n"
        "update public.policies set labels = array['zulu', 'Mike', 'alpha'] "
        f"where id = '{policy['id']}';\n"
        "select name from inserted order by position;"
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.split() == ["alpha", "Mike", "zulu"]


@pytest.mark.parametrize("field", CONTENT_EDITS)
def test_the_database_refuses_a_content_change_that_stays_approved(team, db, field):
    policy = approved(team)
    _, column, value = CONTENT_EDITS[field]
    change = f"update public.policies set labels = array['soc2'], {column} = {value}"
    one = f"where id = '{policy['id']}';"

    silent = sql(f"set local role service_role;\n{change} {one}")
    versioned = sql(f"set local role service_role;\n{change}, version = 2 {one}")
    sent_back = sql(
        f"set local role service_role;\n{change}, version = 2, status = 'pending' {one}"
    )

    assert "Material policy changes" in silent.stderr, silent.stderr
    assert "approved again" in versioned.stderr, versioned.stderr
    assert sent_back.returncode == 0, sent_back.stderr


def test_a_column_added_later_is_covered_without_naming_it(team):
    policy = approved(team)
    one = f"where id = '{policy['id']}';"
    add = "alter table public.policies add column future_rule text not null default '';\n"
    change = "update public.policies set labels = array['soc2'], future_rule = 'new'"

    silent = sql(f"{add}{change} {one}")
    versioned = sql(f"{add}{change}, version = 2 {one}")

    assert "Material policy changes" in silent.stderr, silent.stderr
    assert "approved again" in versioned.stderr, versioned.stderr


@pytest.mark.parametrize("state", ["draft", "pending", "rejected", "inactive"])
def test_the_database_never_changes_status_along_with_labels(team, state):
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace, labels=["auth"])
    result = sql(
        f"update public.policies set status = '{state}' where id = '{policy['id']}';\n"
        "set local role service_role;\n"
        f"update public.policies set labels = array['soc2'], status = 'active' "
        f"where id = '{policy['id']}';"
    )

    assert "Labels and status" in result.stderr, result.stderr


@pytest.mark.parametrize("state", ["draft", "pending", "rejected"])
def test_the_label_write_only_takes_approved_policies(team, db, state):
    team.admin.review(team.workspace, True)
    policy = team.admin.policy(team.workspace, labels=["auth"])
    result = sql(
        f"update public.policies set status = '{state}' where id = '{policy['id']}';\n"
        f"select count(*) from public.update_policy_labels('{policy['id']}', '{team.workspace}', "
        f"1, array['auth'], array['soc2'], null, 'Nobody');"
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "0"


@pytest.mark.parametrize("who", ["admin", "member", "stranger", "anon"])
def test_nobody_reaches_labels_through_the_database(team, person, anon, db, who):
    policy = approved(team)
    holder = {
        "admin": lambda: team.admin.rest,
        "member": lambda: team.member.rest,
        "stranger": lambda: person("Stranger").rest,
        "anon": lambda: anon,
    }[who]()

    written = holder.update("policies", {"labels": ["soc2"]}, id=policy["id"])
    called = holder.rpc(
        "update_policy_labels",
        {
            "p_policy_id": policy["id"],
            "p_workspace_id": team.workspace,
            "p_expected_version": 1,
            "p_expected_labels": ["auth"],
            "p_labels": ["soc2"],
            "p_actor_id": None,
            "p_actor_name": "Forged",
        },
    )

    assert written.status_code in (401, 403), written.text
    assert called.status_code in (401, 403, 404), called.text
    assert row(db, policy)["labels"] == ["auth"]


def test_renaming_a_label_writes_one_history_line_on_each_policy_that_has_it(team, db):
    policy = approved(team, labels=["backend"])
    other = team.admin.policy(team.workspace, name="Other", status="draft", labels=["web"])
    label = db.select("policy_labels", workspace_id=team.workspace, name="backend")[0]
    path = f"/labels/{label['id']}"

    recoloured = team.admin.patch(path, team.workspace, json={"name": "backend", "color": "rose"})
    renamed = team.admin.patch(path, team.workspace, json={"name": "platform"})

    assert recoloured.status_code == renamed.status_code == 200, renamed.text
    assert (row(db, policy)["version"], row(db, policy)["status"]) == (1, "active")
    assert actions(db, policy).count("labels_changed") == 1
    assert "labels_changed" not in actions(db, other)
    event = db.select("policy_approval_events", policy_id=policy["id"], action="labels_changed")[0]
    assert (event["actor_name"], event["actor_id"]) == ("Admin", team.admin.id)
    assert event["note"] == "Before: backend. After: platform."
    history = team.member.get(f"/policies/{policy['id']}/history", team.workspace).json()
    assert history[0]["action"] == "labels_changed"


def test_the_scanner_sees_new_labels_under_a_new_etag(team, db, https):  # noqa: F811
    policy = approved(team)
    key = make_key(team.admin, team.workspace)["key"]
    first = scanner(https, key, team.workspace)
    label = db.select("policy_labels", workspace_id=team.workspace, name="auth")[0]

    def next_read(previous):
        response = scanner(
            https, key, team.workspace, headers={"If-None-Match": previous.headers["etag"]}
        )
        assert response.status_code == 200, response.text
        assert response.headers["etag"] != previous.headers["etag"]
        return response

    save(team.admin, team, policy, labels=["auth", "soc2"])
    saved = next_read(first)
    team.admin.patch(f"/labels/{label['id']}", team.workspace, json={"name": "login"})
    renamed = next_read(saved)

    read = renamed.json()["policies"][0]
    assert (read["labels"], read["version"], read["status"]) == (["login", "soc2"], 1, "active")
    unchanged = scanner(
        https, key, team.workspace, headers={"If-None-Match": renamed.headers["etag"]}
    )
    assert unchanged.status_code == 304
