"""Unit tests for policy_versions storage, read API, schema, and migration consistency."""

import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError
from pydantic import ValidationError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.permissions import NOT_A_MEMBER
from policydesk_api.main import app
from policydesk_api.repositories import policies as policy_repo
from policydesk_api.schemas.policy import PolicyCreateInput, PolicyInput, PolicyUpdateInput
from policydesk_api.services import policies
from tests.unit.conftest import make_user

WORKSPACE = "workspace-1"
OTHER_WORKSPACE = "workspace-2"
USER = make_user()
MIGRATION_PATH = (
    Path(__file__).parents[2] / "supabase" / "migrations" / "20261220060000_policy_versions.sql"
)


class FakePolicyVersionsRepository:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.versions: dict[tuple[str, int], dict] = {}
        self.events: list[dict] = []
        self.activities: list[dict] = []
        self.transitions: list[dict] = []
        self.label_writes: list[dict] = []
        self.version_read_clients: list[object] = []
        self.review = False
        self.admins = 1
        self.write_error: Exception | None = None
        self.library: list[str] = []
        # The names each write said must still be in the library when it lands.
        self.required: list[list[str]] = []

    def add_policy(self, **overrides) -> dict:
        row = {
            "id": f"policy-{len(self.rows) + 1}",
            "workspace_id": WORKSPACE,
            "name": "Passwords",
            "description": "Rotate quarterly",
            "labels": ["auth"],
            "status": "active",
            "effective_from": "2026-01-01",
            "effective_until": "2026-12-31",
            "version": 1,
            "owner_id": "user-1",
            "created_by": "Ada",
            "submitted_by": None,
            "submitted_at": None,
            "created_at": "2026-01-01T00:00:00+00:00",
            "updated_at": "2026-01-01T00:00:00+00:00",
        }
        row.update(overrides)
        self.rows[row["id"]] = row
        self.versions[(row["id"], row["version"])] = {
            "id": f"ver-{row['id']}-{row['version']}",
            "workspace_id": row["workspace_id"],
            "policy_id": row["id"],
            "version": row["version"],
            "name": row["name"],
            "description": row["description"],
            "labels": list(row["labels"]),
            "effective_from": row["effective_from"],
            "effective_until": row["effective_until"],
            "status": row["status"],
            "created_by": row["owner_id"],
            "created_by_name": row["created_by"],
            "created_at": row["updated_at"],
        }
        return row

    def get_review_enabled(self, client, workspace_id):
        return self.review

    def get_policy_row(self, client, policy_id, workspace_id):
        row = self.rows.get(policy_id)
        return dict(row) if row and row["workspace_id"] == workspace_id else None

    def transition_policy_row(
        self,
        client,
        policy_id,
        workspace_id,
        from_statuses,
        version,
        values,
        *,
        actor_id=None,
        actor_name=None,
        expected_labels=None,
        required_labels=(),
    ):
        if self.write_error is not None:
            raise self.write_error
        row = self.rows[policy_id]
        if row["status"] not in from_statuses or row["version"] != version:
            return None
        if expected_labels is not None and row["labels"] != expected_labels:
            return None
        self.transitions.append(
            {
                "policy_id": policy_id,
                "workspace_id": workspace_id,
                "from_statuses": from_statuses,
                "version": version,
                "values": dict(values),
                "actor_id": actor_id,
                "actor_name": actor_name,
            }
        )
        if "version" in values:
            self.required.append(list(required_labels))
        row.update(values)
        return dict(row)

    def create_policy_row(self, client, values, required_labels=()):
        if self.write_error is not None:
            raise self.write_error
        self.required.append(list(required_labels))
        return dict(self.add_policy(**values))

    def update_policy_labels_row(
        self,
        client,
        policy_id,
        workspace_id,
        version,
        expected_labels,
        labels,
        *,
        actor_id,
        actor_name,
        required_labels=(),
    ):
        row = self.rows[policy_id]
        if (
            row["status"] not in ("active", "inactive")
            or row["version"] != version
            or row["labels"] != expected_labels
        ):
            return None
        self.label_writes.append(
            {"policy_id": policy_id, "labels": labels, "actor_name": actor_name}
        )
        self.required.append(list(required_labels))
        row["labels"] = list(labels)
        return dict(row)

    def list_policy_label_names(self, client, workspace_id):
        return [
            label
            for row in self.rows.values()
            if row["workspace_id"] == workspace_id
            for label in row["labels"]
        ]

    def list_label_rows(self, client, workspace_id):
        return [{"name": name} for name in self.library]

    def create_approval_event_row(self, admin, values):
        self.events.append(values)

    def create_activity_row(
        self, client, workspace_id, owner_id, policy_id, policy_name, activity_type
    ):
        self.activities.append(activity_type)

    def list_policy_version_rows(self, client, workspace_id, policy_id):
        self.version_read_clients.append(client)
        rows = [
            dict(row)
            for row in self.versions.values()
            if row["workspace_id"] == workspace_id and row["policy_id"] == policy_id
        ]
        return sorted(rows, key=lambda r: r["version"], reverse=True)

    def get_policy_version_row(self, client, workspace_id, policy_id, version):
        self.version_read_clients.append(client)
        row = self.versions.get((policy_id, version))
        if not row or row["workspace_id"] != workspace_id:
            return None
        return dict(row)


@pytest.fixture
def repo(monkeypatch):
    fake = FakePolicyVersionsRepository()
    monkeypatch.setattr(policies, "repository", fake)
    monkeypatch.setattr(policies, "label_repository", fake, raising=False)
    monkeypatch.setattr(policies, "get_admin_client", lambda: object())
    monkeypatch.setattr(policies, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *args: None)
    return fake


def update_payload(**overrides) -> PolicyUpdateInput:
    values = {
        "name": "Passwords",
        "description": "Rotate quarterly",
        "labels": ["auth"],
        "status": "active",
        "effective_from": "2026-01-01",
        "effective_until": "2026-12-31",
        "expected_version": 1,
    }
    values.update(overrides)
    return PolicyUpdateInput(**values)


@pytest.mark.parametrize(
    ("field", "new_value"),
    [
        ("name", "Passwords updated"),
        ("description", "Rotate every 60 days"),
        ("severity", "high"),
        ("effective_from", "2026-02-01"),
        ("effective_until", "2027-06-30"),
    ],
)
def test_material_edit_bumps_version_and_passes_actor_identity(repo, field, new_value):
    repo.review = True
    row = repo.add_policy(status="active", version=1)
    editor = make_user("user-2", "Mali")

    updated = policies.update_policy(
        editor, WORKSPACE, row["id"], update_payload(**{field: new_value})
    )

    assert updated["version"] == 2
    assert len(repo.transitions) == 1
    transition = repo.transitions[0]
    assert transition["values"]["version"] == 2
    assert transition["actor_id"] == "user-2"
    assert transition["actor_name"] == "Mali"


def save(repo, policy, **overrides) -> dict:
    return policies.update_policy(USER, WORKSPACE, policy["id"], update_payload(**overrides))


@pytest.mark.parametrize(
    ("current", "base", "sent", "expected", "version"),
    [
        # A rename elsewhere, then an old form is saved: the new name stays.
        (["login"], ["auth"], ["auth"], ["login"], 1),
        # The same with one label added.
        (["login"], ["auth"], ["auth", "soc2"], ["login", "soc2"], 1),
        # A merged or deleted label the person did not touch stays gone.
        ([], ["auth"], ["auth"], [], 1),
        # A colleague's new label survives the person's removal of another.
        (["auth", "soc2", "pci"], ["auth", "soc2"], ["auth"], ["auth", "pci"], 1),
        # Both added the same label.
        (["auth", "soc2"], ["auth"], ["auth", "SOC2"], ["auth", "soc2"], 1),
        # Capitals are ignored when comparing.
        (["auth"], ["AUTH"], ["Auth"], ["auth"], 1),
    ],
)
def test_base_labels_apply_only_the_persons_label_changes(
    repo, current, base, sent, expected, version
):
    repo.library = ["login", "soc2", "pci"]
    policy = repo.add_policy(labels=current)

    saved = save(repo, policy, labels=sent, base_labels=base)

    assert saved["labels"] == expected
    assert saved["version"] == version
    assert all("base_labels" not in change["values"] for change in repo.transitions)


@pytest.mark.parametrize(
    ("base", "sent"),
    [
        (["auth"], []),  # removes a label that was renamed
        ([], ["auth"]),  # adds a label that was renamed
    ],
)
def test_changing_a_label_that_is_gone_saves_nothing(repo, base, sent):
    repo.library = ["login"]
    policy = repo.add_policy(labels=["login"])

    with pytest.raises(HTTPException) as caught:
        save(repo, policy, labels=sent, base_labels=base, name="Passwords updated")

    assert caught.value.status_code == 409
    assert caught.value.detail == {
        "reason": "label_changed",
        "message": "The label “auth” was changed while you were editing. "
        "Check the labels, then save again.",
    }
    assert repo.transitions == []


@pytest.mark.parametrize(
    ("status", "labels", "base", "required"),
    [
        ("active", ["auth", "soc2"], ["auth"], ["soc2"]),
        ("draft", ["auth", "SOC2"], ["auth"], ["SOC2"]),
        ("draft", ["auth", "soc2"], None, ["soc2"]),
    ],
    ids=["approved", "with-base-labels", "full-list"],
)
def test_a_save_names_the_added_labels_that_must_still_exist(repo, status, labels, base, required):
    repo.library = ["auth", "soc2"]
    policy = repo.add_policy(status=status, labels=["auth"])

    save(repo, policy, labels=labels, base_labels=base)

    assert repo.required == [required]


@pytest.mark.parametrize(
    ("labels", "required"),
    [(["SOC2", "brand-new"], ["SOC2"]), (["brand-new"], []), ([], [])],
)
def test_a_new_policy_names_the_labels_that_must_still_exist(repo, labels, required):
    repo.library = ["soc2"]

    policies.create_policy(USER, WORKSPACE, PolicyInput(name="Passwords", labels=labels))

    assert repo.required == [required]


@pytest.mark.parametrize("write", ["create", "edit", "label-only"])
def test_a_label_that_disappeared_during_the_write_saves_nothing(repo, monkeypatch, write):
    repo.library = ["auth", "soc2"]
    policy = repo.add_policy(status="draft" if write == "edit" else "active", labels=["auth"])
    refusal = APIError(
        {"message": policies.LABEL_GONE, "code": "23514", "hint": None, "details": "soc2"}
    )

    def refuse(*args, **values):
        raise refusal

    for name in ("create_policy_row", "transition_policy_row", "update_policy_labels_row"):
        monkeypatch.setattr(repo, name, refuse)

    with pytest.raises(HTTPException) as caught:
        if write == "create":
            policies.create_policy(USER, WORKSPACE, PolicyInput(name="New", labels=["soc2"]))
        else:
            save(repo, policy, labels=["auth", "soc2"], base_labels=["auth"])

    assert caught.value.status_code == 409
    assert caught.value.detail == {
        "reason": "label_changed",
        "message": "The label “soc2” was changed while you were editing. "
        "Check the labels, then save again.",
    }
    assert (repo.events, repo.activities) == ([], [])


@pytest.mark.parametrize("status", ["draft", "pending", "rejected"])
def test_a_full_list_cannot_bring_back_a_label_that_is_gone(repo, status):
    repo.library = ["login"]
    policy = repo.add_policy(status=status, labels=["login"])

    with pytest.raises(HTTPException) as caught:
        save(repo, policy, labels=["login", "auth"], name="Passwords updated")

    assert caught.value.status_code == 409
    assert caught.value.detail == {
        "reason": "label_changed",
        "message": "The label “auth” isn’t in this workspace. It may have been renamed, merged "
        "or deleted. Create it first, or choose another label.",
    }
    assert (repo.transitions, repo.required) == ([], [])


def create(labels, picked=None):
    values = {"name": "Passwords", "labels": labels, "pickedLabels": picked}
    return policies.create_policy(USER, WORKSPACE, PolicyCreateInput(**values))


@pytest.mark.parametrize(
    ("labels", "picked", "required"),
    [
        (["soc2"], ["soc2"], ["soc2"]),
        # A starter template's name, or one typed now, is not picked and is created.
        (["SOC2", "starter-only"], ["soc2"], ["SOC2"]),
        # On a policy but not in the library still counts as existing.
        (["legacy"], ["legacy"], []),
        # A name that is picked but no longer selected does not matter.
        (["starter-only"], ["gone"], []),
    ],
)
def test_a_new_policy_keeps_picked_and_new_labels_apart(repo, labels, picked, required):
    repo.library = ["soc2"]
    repo.add_policy(labels=["legacy"])

    create(labels, picked)

    assert repo.required == [required]
    assert "picked_labels" not in list(repo.rows.values())[-1]


def test_a_new_policy_with_a_picked_label_that_is_gone_saves_nothing(repo):
    repo.library = ["soc2"]

    with pytest.raises(HTTPException) as caught:
        create(["soc2", "auth"], picked=["AUTH"])

    assert caught.value.status_code == 409
    assert caught.value.detail == {
        "reason": "label_changed",
        "message": "The label “auth” was changed while you were editing. "
        "Check the labels, then save again.",
    }
    assert (repo.rows, repo.events, repo.activities) == ({}, [], [])


def test_a_create_request_may_name_the_picked_labels():
    assert PolicyCreateInput(name="Passwords").picked_labels is None
    for picked in (["x"] * 201, ["x" * 201]):
        with pytest.raises(ValidationError):
            PolicyCreateInput(name="Passwords", pickedLabels=picked)


def _function_columns(function: str) -> tuple[list[str], str]:
    """The insert columns and the select list of the newest definition of ``function``."""
    migrations = sorted(MIGRATION_PATH.parent.glob("*.sql"))
    sql = next(
        text
        for text in (path.read_text() for path in reversed(migrations))
        if f"function public.{function}(" in text
    )
    body = sql.split(f"function public.{function}(", 1)[1].split("$$;", 1)[0]
    columns, rest = body.split("insert into public.policies (", 1)[1].split(")", 1)
    selected = rest.split("select", 1)[1].split("from jsonb_populate_record", 1)[0]
    return [column.strip() for column in columns.split(",")], selected


def test_every_field_of_a_new_policy_survives_the_database_function(repo, monkeypatch):
    """A new policy that uses library labels is written column by column, so a field that the
    function does not name would be lost without an error. The list comes from what the API
    sends, so a field added later is checked without touching this test."""
    repo.review = True
    repo.library = ["soc2"]
    sent: dict = {}
    original = repo.create_policy_row
    monkeypatch.setattr(
        repo,
        "create_policy_row",
        lambda client, values, required_labels=(): (
            sent.update(values) or original(client, values, required_labels)
        ),
    )

    create(["soc2"], picked=["soc2"])

    columns, selected = _function_columns("create_policy_with_labels")
    assert set(PolicyInput.model_fields) - {"local_date"} <= set(sent)
    assert set(sent) - set(columns) == set()
    for column in sent:
        assert re.search(rf"\bsent\.{column}\b", selected), column


def test_merged_labels_still_respect_the_limit(repo):
    current = [f"label-{index}" for index in range(50)]
    repo.library = ["extra"]
    policy = repo.add_policy(labels=current)

    with pytest.raises(HTTPException) as caught:
        save(repo, policy, labels=["extra"], base_labels=[])

    assert caught.value.status_code == 422
    assert repo.transitions == []


def test_a_save_without_base_labels_replaces_the_labels(repo):
    repo.library = ["auth"]
    policy = repo.add_policy(status="draft", labels=["login"])

    assert save(repo, policy, labels=["auth"])["labels"] == ["auth"]


@pytest.mark.parametrize("status", ["active", "inactive"])
@pytest.mark.parametrize("changes", [{}, {"name": "Passwords updated"}, {"status": "draft"}])
def test_changing_an_approved_policys_labels_needs_the_base_labels(repo, status, changes):
    # Someone else's label save does not move the version, so a full list could undo it.
    repo.review = True
    policy = repo.add_policy(status=status, labels=["auth", "theirs"])

    with pytest.raises(HTTPException) as caught:
        save(repo, policy, labels=["auth"], **changes)

    assert (caught.value.status_code, caught.value.detail) == (409, policies.BASE_LABELS_REQUIRED)
    assert policy["labels"] == ["auth", "theirs"]
    assert (repo.label_writes, repo.transitions) == ([], [])


def test_a_database_refusal_to_keep_the_approval_is_a_conflict(repo):
    row = repo.add_policy(status="draft")
    repo.write_error = APIError(
        {
            "message": "A changed policy has to be approved again.",
            "code": "23514",
            "hint": None,
            "details": None,
        }
    )

    with pytest.raises(HTTPException) as refused:
        policies.update_policy(make_user(), WORKSPACE, row["id"], update_payload(name="New name"))

    assert (refused.value.status_code, refused.value.detail) == (409, policies.CONFLICT_DETAIL)


@pytest.mark.parametrize("review", [True, False])
@pytest.mark.parametrize("status", ["active", "inactive"])
def test_a_label_only_save_writes_only_the_labels(repo, review, status):
    repo.review = review
    repo.library = ["soc2"]
    policy = repo.add_policy(status=status)

    saved = save(repo, policy, labels=["auth", "soc2"], base_labels=["auth"])

    assert (saved["version"], saved["status"]) == (1, status)
    assert saved["labels"] == ["auth", "soc2"]
    assert repo.label_writes == [
        {"policy_id": policy["id"], "labels": ["auth", "soc2"], "actor_name": USER.name}
    ]
    # The database writes the history line with the change; nothing else is recorded.
    assert (repo.transitions, repo.events, repo.activities) == ([], [], [])


@pytest.mark.parametrize(
    ("field", "new_value"),
    [
        ("name", "Passwords updated"),
        ("description", "Rotate every 60 days"),
        ("severity", "high"),
        ("effective_from", "2026-02-01"),
        ("effective_until", "2027-06-30"),
        ("status", "draft"),
    ],
)
def test_a_label_change_mixed_with_anything_else_needs_approval_again(repo, field, new_value):
    repo.review = True
    repo.library = ["auth", "soc2"]
    policy = repo.add_policy()

    saved = save(repo, policy, labels=["soc2"], base_labels=["auth"], **{field: new_value})

    assert saved["version"] == 2
    assert saved["status"] == ("draft" if field == "status" else "pending")
    assert repo.label_writes == []


@pytest.mark.parametrize("status", ["draft", "pending", "rejected"])
def test_a_label_change_on_an_unapproved_policy_is_an_edit_as_before(repo, status):
    repo.review = True
    repo.library = ["soc2"]
    policy = repo.add_policy(status=status)

    saved = save(repo, policy, labels=["soc2"])

    assert (saved["version"], saved["status"]) == (2, "pending")
    assert repo.label_writes == []


@pytest.mark.parametrize("changes", [{"labels": ["soc2"]}, {"name": "Passwords updated"}])
def test_labels_that_changed_under_the_save_are_a_conflict(repo, monkeypatch, changes):
    repo.library = ["auth", "soc2"]
    policy = repo.add_policy()
    read_before = {**policy, "labels": list(policy["labels"])}
    policy["labels"] = ["renamed"]
    monkeypatch.setattr(repo, "get_policy_row", lambda *args: dict(read_before))

    with pytest.raises(HTTPException) as caught:
        save(repo, policy, base_labels=["auth"], **changes)

    assert (caught.value.status_code, caught.value.detail) == (409, policies.CONFLICT_DETAIL)
    assert policy["labels"] == ["renamed"]
    assert (repo.label_writes, repo.transitions) == ([], [])


def test_a_status_change_alone_writes_no_content(repo):
    repo.review = True
    policy = repo.add_policy(status="draft")

    save(repo, policy)

    written = repo.transitions[0]["values"]
    assert set(written) == {"status", "submitted_by", "submitted_at"}


def test_label_write_uses_its_own_rpc():
    admin = MagicMock()
    admin.rpc.return_value.execute.return_value = SimpleNamespace(data=[])

    result = policy_repo.update_policy_labels_row(
        admin,
        "policy-1",
        WORKSPACE,
        3,
        ["auth"],
        ["soc2"],
        actor_id="user-1",
        actor_name="Ada",
        required_labels=["soc2"],
    )

    assert result is None
    admin.rpc.assert_called_once_with(
        "update_policy_labels",
        {
            "p_policy_id": "policy-1",
            "p_workspace_id": WORKSPACE,
            "p_expected_version": 3,
            "p_expected_labels": ["auth"],
            "p_labels": ["soc2"],
            "p_actor_id": "user-1",
            "p_actor_name": "Ada",
            "p_required_labels": ["soc2"],
        },
    )


def test_review_off_error_from_versioned_update_maps_to_conflict(repo):
    row = repo.add_policy(status="draft", version=1)
    repo.write_error = APIError(
        {"message": policies.REVIEW_OFF, "code": "23514", "hint": None, "details": None}
    )

    with pytest.raises(HTTPException) as refused:
        policies.update_policy(make_user(), WORKSPACE, row["id"], update_payload(name="New name"))

    assert (refused.value.status_code, refused.value.detail) == (409, policies.REVIEW_OFF)


def test_transition_policy_row_uses_atomic_rpc_when_version_bumps():
    admin = MagicMock()
    rpc_result = SimpleNamespace(data=[{"id": "policy-1", "version": 2, "status": "pending"}])
    admin.rpc.return_value.execute.return_value = rpc_result

    updated = policy_repo.transition_policy_row(
        admin,
        "policy-1",
        WORKSPACE,
        ["active"],
        1,
        {
            "name": "Passwords v2",
            "description": "Updated",
            "labels": ["auth"],
            "effective_from": "2026-01-01",
            "effective_until": "2026-12-31",
            "status": "pending",
            "version": 2,
            "submitted_by": "user-2",
            "submitted_at": "2026-12-20T05:00:00+00:00",
        },
        actor_id="user-2",
        actor_name="Mali",
    )

    assert updated == {"id": "policy-1", "version": 2, "status": "pending"}
    admin.rpc.assert_called_once()
    fn_name, params = admin.rpc.call_args.args
    assert fn_name == "update_policy_with_version"
    assert params["p_policy_id"] == "policy-1"
    assert params["p_workspace_id"] == WORKSPACE
    assert params["p_from_statuses"] == ["active"]
    assert params["p_expected_version"] == 1
    assert params["p_new_version"] == 2
    assert params["p_name"] == "Passwords v2"
    assert params["p_description"] == "Updated"
    assert params["p_labels"] == ["auth"]
    assert params["p_effective_from"] == "2026-01-01"
    assert params["p_effective_until"] == "2026-12-31"
    assert params["p_status"] == "pending"
    assert params["p_update_submission"] is True
    assert params["p_submitted_by"] == "user-2"
    assert params["p_submitted_at"] == "2026-12-20T05:00:00+00:00"
    assert params["p_actor_id"] == "user-2"
    assert params["p_actor_name"] == "Mali"


@pytest.mark.parametrize("required", [["soc2"], []])
def test_a_new_policy_with_existing_labels_is_written_under_the_label_lock(required):
    admin = MagicMock()
    admin.rpc.return_value.execute.return_value = SimpleNamespace(data=[{"id": "policy-1"}])
    inserted = admin.table.return_value.insert.return_value.select.return_value.single.return_value
    inserted.execute.return_value = SimpleNamespace(data={"id": "policy-1"})
    values = {"name": "Passwords", "labels": ["soc2"]}

    row = policy_repo.create_policy_row(admin, values, required_labels=required)

    assert row == {"id": "policy-1"}
    if required:
        admin.rpc.assert_called_once_with(
            "create_policy_with_labels", {"p_policy": values, "p_required_labels": ["soc2"]}
        )
        admin.table.assert_not_called()
    else:
        admin.rpc.assert_not_called()


def test_transition_policy_row_returns_none_when_rpc_updates_nothing():
    admin = MagicMock()
    admin.rpc.return_value.execute.return_value = SimpleNamespace(data=[])

    updated = policy_repo.transition_policy_row(
        admin,
        "policy-1",
        WORKSPACE,
        ["active"],
        1,
        {"name": "Passwords v2", "status": "pending", "version": 2},
        actor_id="user-2",
        actor_name="Mali",
    )

    assert updated is None


def test_transition_policy_row_keeps_direct_update_when_version_is_unchanged():
    admin = MagicMock()
    query = admin.table.return_value.update.return_value
    query.eq.return_value = query
    query.in_.return_value = query
    query.select.return_value = query
    query.maybe_single.return_value.execute.return_value = SimpleNamespace(
        data={"id": "policy-1", "version": 1, "status": "active"}
    )

    updated = policy_repo.transition_policy_row(
        admin, "policy-1", WORKSPACE, ["pending"], 1, {"status": "active"}
    )

    assert updated == {"id": "policy-1", "version": 1, "status": "active"}
    admin.rpc.assert_not_called()
    admin.table.assert_called_once_with("policies")


def test_list_policy_versions_returns_newest_first_using_user_client(repo):
    row = repo.add_policy(version=2, status="active", description="Version 2")
    repo.versions[(row["id"], 3)] = {
        "id": "ver-3",
        "workspace_id": WORKSPACE,
        "policy_id": row["id"],
        "version": 3,
        "name": "Passwords v3",
        "description": "Version 3 waiting",
        "labels": ["auth", "strict"],
        "effective_from": "2026-01-01",
        "effective_until": None,
        "status": "pending",
        "created_by": "user-2",
        "created_by_name": "Mali",
        "created_at": "2026-12-20T05:00:00+00:00",
    }
    user = make_user("user-3", "Reviewer")

    versions = policies.list_policy_versions(user, WORKSPACE, row["id"])

    assert [v["version"] for v in versions] == [3, 2]
    assert versions[0] == {
        "id": "ver-3",
        "workspaceId": WORKSPACE,
        "policyId": row["id"],
        "version": 3,
        "name": "Passwords v3",
        "description": "Version 3 waiting",
        "labels": ["auth", "strict"],
        "effectiveFrom": "2026-01-01",
        "effectiveUntil": None,
        "severity": "medium",
        "status": "pending",
        "createdBy": "user-2",
        "createdByName": "Mali",
        "createdAt": "2026-12-20T05:00:00+00:00",
    }
    assert versions[1]["status"] == "active"
    assert repo.version_read_clients == [user.supabase]


def test_get_policy_version_returns_requested_version(repo):
    row = repo.add_policy(version=2, status="active", description="Applies now")
    user = make_user("user-3", "Reviewer")

    version = policies.get_policy_version(user, WORKSPACE, row["id"], 2)

    assert version["version"] == 2
    assert version["description"] == "Applies now"
    assert version["status"] == "active"
    assert repo.version_read_clients == [user.supabase]


def test_version_reads_refuse_missing_or_other_workspace_policy(repo):
    other = repo.add_policy(workspace_id=OTHER_WORKSPACE, version=1)
    user = make_user()

    with pytest.raises(HTTPException) as list_err:
        policies.list_policy_versions(user, WORKSPACE, other["id"])
    with pytest.raises(HTTPException) as get_err:
        policies.get_policy_version(user, WORKSPACE, other["id"], 1)
    with pytest.raises(HTTPException) as missing_err:
        policies.list_policy_versions(user, WORKSPACE, "missing-policy")

    assert list_err.value.status_code == 404
    assert get_err.value.status_code == 404
    assert missing_err.value.status_code == 404
    assert repo.version_read_clients == []


def test_get_policy_version_returns_404_for_missing_version(repo):
    row = repo.add_policy(version=1)

    with pytest.raises(HTTPException) as err:
        policies.get_policy_version(make_user(), WORKSPACE, row["id"], 99)

    assert err.value.status_code == 404


def test_policy_version_response_schema_validates_and_aliases():
    from policydesk_api.schemas.policy import PolicyVersionResponse

    model = PolicyVersionResponse(
        id="ver-1",
        workspace_id=WORKSPACE,
        policy_id="policy-1",
        version=1,
        name="Rule",
        description="Body",
        labels=["sec"],
        effective_from=None,
        effective_until=None,
        status="active",
        created_by=None,
        created_by_name="Ada",
        created_at="2026-12-20T05:00:00+00:00",
    )
    assert model.model_dump(by_alias=True) == {
        "id": "ver-1",
        "workspaceId": WORKSPACE,
        "policyId": "policy-1",
        "version": 1,
        "name": "Rule",
        "description": "Body",
        "labels": ["sec"],
        "effectiveFrom": None,
        "effectiveUntil": None,
        "severity": "medium",
        "status": "active",
        "createdBy": None,
        "createdByName": "Ada",
        "createdAt": "2026-12-20T05:00:00+00:00",
    }

    with pytest.raises(ValidationError):
        PolicyVersionResponse(
            id="ver-1",
            workspace_id=WORKSPACE,
            policy_id="policy-1",
            version=0,
            name="Rule",
            status="active",
            created_at="2026-12-20T05:00:00+00:00",
        )

    with pytest.raises(ValidationError):
        PolicyVersionResponse(
            id="ver-1",
            workspace_id=WORKSPACE,
            policy_id="policy-1",
            version=2_147_483_648,
            name="Rule",
            status="active",
            created_at="2026-12-20T05:00:00+00:00",
        )

    legacy = PolicyVersionResponse(
        id="ver-legacy",
        workspace_id=WORKSPACE,
        policy_id="policy-1",
        version=2,
        name="Legacy v2",
        status="active",
        created_by=None,
        created_by_name="Unknown member",
        created_at=None,
    )
    assert legacy.model_dump(by_alias=True)["createdAt"] is None


def test_version_routes_return_camelcase_and_enforce_validation_and_permissions(repo, monkeypatch):
    row = repo.add_policy(version=2, status="active", description="Applies now")
    user = make_user("user-3", "Reviewer")
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        client = TestClient(app)

        list_resp = client.get(f"/api/v1/policies/{row['id']}/versions?workspace_id={WORKSPACE}")
        assert list_resp.status_code == 200
        assert [item["version"] for item in list_resp.json()] == [2]
        assert list_resp.json()[0]["workspaceId"] == WORKSPACE
        assert list_resp.json()[0]["policyId"] == row["id"]
        assert list_resp.json()[0]["createdByName"] == "Ada"

        get_resp = client.get(f"/api/v1/policies/{row['id']}/versions/2?workspace_id={WORKSPACE}")
        assert get_resp.status_code == 200
        assert get_resp.json()["description"] == "Applies now"

        assert (
            client.get(
                f"/api/v1/policies/{row['id']}/versions/0?workspace_id={WORKSPACE}"
            ).status_code
            == 422
        )
        assert (
            client.get(
                f"/api/v1/policies/{row['id']}/versions/2147483648?workspace_id={WORKSPACE}"
            ).status_code
            == 422
        )
        assert (
            client.get(
                f"/api/v1/policies/{row['id']}/versions/2147483647?workspace_id={WORKSPACE}"
            ).status_code
            == 404
        )
        assert client.get(f"/api/v1/policies/{row['id']}/versions?workspace_id=").status_code == 422

        def deny(*args):
            raise HTTPException(status_code=403, detail=NOT_A_MEMBER)

        monkeypatch.setattr(policies, "require_reviewer_or_above", deny)
        assert (
            client.get(
                f"/api/v1/policies/{row['id']}/versions?workspace_id={WORKSPACE}"
            ).status_code
            == 403
        )
        assert (
            client.get(
                f"/api/v1/policies/{row['id']}/versions/2?workspace_id={WORKSPACE}"
            ).status_code
            == 403
        )
    finally:
        app.dependency_overrides.clear()


def test_migration_matches_material_fields_and_locks_down_writes():
    sql = MIGRATION_PATH.read_text()

    assert "create table if not exists public.policy_versions" in sql
    assert "unique (policy_id, version)" in sql
    assert "alter table public.policy_versions enable row level security;" in sql
    assert "revoke all on table public.policy_versions from anon, authenticated;" in sql
    assert "grant select on table public.policy_versions to authenticated;" in sql
    assert "insert into public.policy_versions" in sql
    assert "created_at timestamptz default now()" in sql
    assert "from public.policy_approval_events e" in sql
    assert "e.action = 'reopened'" in sql
    assert "e.action in ('reopened', 'submitted', 'published')" not in sql
    assert "order by e.occurred_at asc, e.id asc" in sql
    assert "when greatest(coalesce(p.version, 1), 1) = 1 then p.owner_id" in sql
    assert "when greatest(coalesce(p.version, 1), 1) = 1 then p.created_at" in sql
    assert "policydesk.label_rename" in sql
    marker = "create or replace function public.enforce_policy_version_bump()"
    latest = [
        text
        for path in sorted(MIGRATION_PATH.parent.glob("*.sql"))
        if marker in (text := path.read_text())
    ][-1]
    trigger = latest[latest.index(marker) :].split("$$;", 1)[0]
    # Whole rows are compared, so only the columns listed here change without a new version.
    free = re.search(r"v_bookkeeping constant text\[\] := array\[(.*?)\]", trigger, re.S)[1]
    columns = set(re.findall(r"'(\w+)'", free))
    assert columns == {
        "labels",
        "status",
        "version",
        "updated_at",
        "submitted_by",
        "submitted_at",
        "owner_id",
        "read_confirmation_required",
        "read_confirmation_version",
    }
    assert columns.isdisjoint(policies.MATERIAL_FIELDS)
    assert "to_jsonb(new) - v_bookkeeping" in trigger
    assert "label_rename" not in trigger
