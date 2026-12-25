"""Which status a policy ends up in: draft or active, review on or off, and edits after approval."""

import pytest
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.schemas.policy import PolicyInput, PolicyUpdateInput
from policydesk_api.services import policies
from tests.unit.conftest import make_user

WORKSPACE = "workspace-1"


class FakePolicyRepository:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.events: list[dict] = []
        self.activities: list[dict] = []
        self.review = False
        self.admins = 1
        self.conflict = False
        self.write_error: Exception | None = None

    def add(self, **overrides) -> dict:
        row = {
            "id": f"policy-{len(self.rows) + 1}",
            "workspace_id": WORKSPACE,
            "name": "Passwords",
            "description": "Rotate",
            "labels": ["a", "b"],
            "status": "draft",
            "effective_from": None,
            "effective_until": None,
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
        return row

    def get_review_enabled(self, client, workspace_id):
        return self.review

    def get_policy_row(self, client, policy_id, workspace_id):
        row = self.rows.get(policy_id)
        return dict(row) if row and row["workspace_id"] == workspace_id else None

    def list_label_rows(self, client, workspace_id):
        return []

    def create_policy_row(self, client, values, required_labels=()):
        self._maybe_fail()
        return dict(self.add(**values))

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
        self._maybe_fail()
        row = self.rows[policy_id]
        if self.conflict or row["status"] not in from_statuses or row["version"] != version:
            return None
        row.update(values)
        return dict(row)

    def create_approval_event_row(self, admin, values):
        self.events.append(values)

    def create_activity_row(
        self, client, workspace_id, owner_id, policy_id, policy_name, activity_type
    ):
        self.activities.append(
            {
                "workspace_id": workspace_id,
                "owner_id": owner_id,
                "policy_id": policy_id,
                "policy_name": policy_name,
                "activity_type": activity_type,
            }
        )

    def count_active_writers(self, admin, workspace_id):
        return self.admins

    def _maybe_fail(self):
        if self.write_error:
            raise self.write_error

    @property
    def actions(self):
        return [event["action"] for event in self.events]


@pytest.fixture
def repo(monkeypatch):
    fake = FakePolicyRepository()
    monkeypatch.setattr(policies, "repository", fake)
    monkeypatch.setattr(policies, "label_repository", fake)
    monkeypatch.setattr(policies, "get_admin_client", object)
    monkeypatch.setattr(policies, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *args: None)
    return fake


def payload(**overrides) -> PolicyInput:
    values = {
        "name": "Passwords",
        "description": "Rotate",
        "labels": ["a", "b"],
        "status": "active",
    }
    values.update(overrides)
    return PolicyInput(**values)


def update_payload(expected_version: int = 1, **overrides) -> PolicyUpdateInput:
    values = {
        "name": "Passwords",
        "description": "Rotate",
        "labels": ["a", "b"],
        "status": "active",
        "expected_version": expected_version,
    }
    values.update(overrides)
    return PolicyUpdateInput(**values)


@pytest.mark.parametrize(
    ("review", "requested", "expected", "events"),
    [
        (False, "draft", "draft", []),
        (False, "active", "active", ["published"]),
        (False, "pending", "active", ["published"]),
        (True, "draft", "draft", []),
        (True, "active", "pending", ["submitted"]),
        (True, "pending", "pending", ["submitted"]),
    ],
)
def test_new_policy_status_follows_the_review_setting_not_the_client(
    repo, review, requested, expected, events
):
    repo.review = review

    policy = policies.create_policy(make_user(), WORKSPACE, payload(status=requested))

    assert policy["status"] == expected
    assert repo.actions == events
    assert policy["submittedBy"] == ("user-1" if expected == "pending" else None)


@pytest.mark.parametrize(
    ("review", "requested", "expected", "events"),
    [
        (False, "draft", "draft", []),
        (False, "active", "active", ["published"]),
        (True, "draft", "draft", []),
        (True, "active", "pending", ["submitted"]),
    ],
)
def test_editing_a_draft(repo, review, requested, expected, events):
    repo.review = review
    row = repo.add(status="draft")

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(name="New name", status=requested)
    )

    assert (policy["status"], policy["version"], repo.actions) == (expected, 2, events)


@pytest.mark.parametrize("approved", ["active", "inactive"])
def test_editing_an_approved_policy_with_review_on_reopens_it(repo, approved):
    repo.review = True
    row = repo.add(status=approved)

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(description="Changed")
    )

    assert (policy["status"], policy["version"]) == ("pending", 2)
    assert repo.actions == ["reopened", "submitted"]


@pytest.mark.parametrize("approved", ["active", "inactive"])
def test_editing_an_approved_policy_with_review_off_never_turns_it_on_or_off(repo, approved):
    row = repo.add(status=approved)

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(description="Changed")
    )

    assert (policy["status"], policy["version"]) == (approved, 2)
    assert repo.actions == ["published"]


def test_a_published_policy_cannot_go_back_to_draft_with_review_off(repo):
    row = repo.add(status="active")

    with pytest.raises(HTTPException) as refused:
        policies.update_policy(
            make_user(), WORKSPACE, row["id"], update_payload(description="Changed", status="draft")
        )

    assert refused.value.status_code == 409
    assert repo.rows[row["id"]]["description"] == "Rotate"


@pytest.mark.parametrize("review", [True, False])
def test_saving_without_material_changes_keeps_the_approval(repo, review):
    repo.review = review
    row = repo.add(status="active", effective_from=None, description=None)

    # Reordered labels and empty description are not edits.
    policy = policies.update_policy(
        make_user(),
        WORKSPACE,
        row["id"],
        update_payload(labels=["b", "a"], description="", effective_from=None, status="draft"),
    )

    assert (policy["status"], policy["version"], repo.actions) == ("active", 1, [])


@pytest.mark.parametrize(
    "field", ["name", "description", "severity", "effective_from", "effective_until"]
)
def test_each_material_field_invalidates_the_approval(repo, field):
    repo.review = True
    row = repo.add(status="active")
    change = {"severity": "high"}.get(field, "2027-01-01")

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(**{field: change})
    )

    assert policy["status"] == "pending"


def test_saving_a_pending_policy_without_changes_does_not_resubmit_it(repo):
    repo.review = True
    row = repo.add(status="pending", submitted_by="user-2")

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(status="pending")
    )

    assert (policy["submittedBy"], repo.actions) == ("user-2", [])


def test_withdrawing_a_pending_policy_to_draft_clears_the_submission(repo):
    repo.review = True
    row = repo.add(
        status="pending", submitted_by="user-2", submitted_at="2026-01-01T00:00:00+00:00"
    )

    policy = policies.update_policy(
        make_user(), WORKSPACE, row["id"], update_payload(status="draft")
    )

    assert (policy["status"], policy["submittedBy"], policy["submittedAt"]) == ("draft", None, None)


def test_publish_makes_a_draft_active_when_review_is_off(repo):
    row = repo.add(status="draft")

    assert policies.publish_policy(make_user(), WORKSPACE, row["id"])["status"] == "active"
    assert repo.actions == ["published"]


@pytest.mark.parametrize(
    ("review", "status"), [(True, "draft"), (False, "active"), (False, "inactive")]
)
def test_publish_is_refused_with_review_on_or_for_a_non_draft(repo, review, status):
    repo.review = review
    row = repo.add(status=status)

    with pytest.raises(HTTPException) as refused:
        policies.publish_policy(make_user(), WORKSPACE, row["id"])

    assert refused.value.status_code == 409


@pytest.mark.parametrize("action", ["submit", "approve", "reject"])
def test_review_actions_are_refused_when_review_is_off(repo, action):
    row = repo.add(status="draft" if action == "submit" else "pending")

    with pytest.raises(HTTPException) as refused:
        if action == "submit":
            policies.submit_policy(make_user(), WORKSPACE, row["id"], "why")
        else:
            getattr(policies, f"{action}_policy")(make_user(), WORKSPACE, row["id"], "why", 1)

    assert (refused.value.status_code, refused.value.detail) == (409, policies.REVIEW_OFF)


@pytest.mark.parametrize(
    ("status", "allowed"),
    [("draft", True), ("rejected", True), ("pending", False), ("active", False)],
)
def test_only_drafts_and_rejected_policies_can_be_submitted(repo, status, allowed):
    repo.review = True
    row = repo.add(status=status)

    if allowed:
        assert (
            policies.submit_policy(make_user(), WORKSPACE, row["id"], "please")["status"]
            == "pending"
        )
    else:
        with pytest.raises(HTTPException) as refused:
            policies.submit_policy(make_user(), WORKSPACE, row["id"], "please")
        assert refused.value.status_code == 409


def test_another_admin_must_approve_your_own_submission(repo):
    repo.review, repo.admins = True, 2
    row = repo.add(status="pending", submitted_by="user-1")

    with pytest.raises(HTTPException) as refused:
        policies.approve_policy(make_user("user-1"), WORKSPACE, row["id"], "", 1)

    assert refused.value.status_code == 403
    assert repo.rows[row["id"]]["status"] == "pending"


@pytest.mark.parametrize(
    ("admins", "approver", "self_approved"), [(1, "user-1", True), (2, "user-2", False)]
)
def test_approval_records_whether_it_was_a_self_approval(repo, admins, approver, self_approved):
    repo.review, repo.admins = True, admins
    row = repo.add(status="pending", submitted_by="user-1")

    assert (
        policies.approve_policy(make_user(approver), WORKSPACE, row["id"], "ok", 1)["status"]
        == "active"
    )
    assert repo.events[-1]["self_approved"] is self_approved


@pytest.mark.parametrize("action", ["approve", "reject"])
def test_only_pending_policies_can_be_decided(repo, action):
    repo.review = True
    row = repo.add(status="draft")

    with pytest.raises(HTTPException) as refused:
        getattr(policies, f"{action}_policy")(make_user(), WORKSPACE, row["id"], "why", 1)

    assert refused.value.status_code == 409


def test_rejecting_needs_a_reason(repo):
    repo.review = True
    row = repo.add(status="pending")

    with pytest.raises(HTTPException) as refused:
        policies.reject_policy(make_user(), WORKSPACE, row["id"], "   ", 1)

    assert refused.value.status_code == 422


@pytest.mark.parametrize(
    ("current", "requested", "action"),
    [("active", "inactive", "deactivated"), ("inactive", "active", "reactivated")],
)
def test_admins_turn_approved_policies_on_and_off(repo, current, requested, action):
    row = repo.add(status=current)

    assert (
        policies.set_policy_status(make_user(), WORKSPACE, row["id"], requested)["status"]
        == requested
    )
    assert repo.actions == [action]


def test_setting_the_current_status_records_nothing(repo):
    row = repo.add(status="active")

    policies.set_policy_status(make_user(), WORKSPACE, row["id"], "active")

    assert repo.actions == []


@pytest.mark.parametrize("status", ["draft", "pending", "rejected"])
def test_unapproved_policies_cannot_be_turned_on(repo, status):
    row = repo.add(status=status)

    with pytest.raises(HTTPException) as refused:
        policies.set_policy_status(make_user(), WORKSPACE, row["id"], "active")

    assert refused.value.status_code == 409


def test_a_policy_changed_by_someone_else_is_not_overwritten(repo):
    repo.review, repo.conflict = True, True
    row = repo.add(status="pending", submitted_by="user-2")

    with pytest.raises(HTTPException) as refused:
        policies.approve_policy(make_user(), WORKSPACE, row["id"], "", 1)

    assert (refused.value.status_code, repo.actions) == (409, [])


def test_review_switched_off_during_a_submission_is_reported_as_a_conflict(repo):
    repo.review = True
    repo.write_error = APIError(
        {"message": policies.REVIEW_OFF, "code": "23514", "hint": None, "details": None}
    )

    with pytest.raises(HTTPException) as refused:
        policies.create_policy(make_user(), WORKSPACE, payload())

    assert refused.value.status_code == 409


def test_other_database_errors_are_not_swallowed(repo):
    repo.write_error = APIError({"message": "boom", "code": "XX000", "hint": None, "details": None})

    with pytest.raises(APIError):
        policies.create_policy(make_user(), WORKSPACE, payload())


def test_a_policy_from_another_workspace_is_not_found(repo):
    row = repo.add(workspace_id="workspace-2")

    with pytest.raises(HTTPException) as refused:
        policies.publish_policy(make_user(), WORKSPACE, row["id"])

    assert refused.value.status_code == 404


def test_stale_approval_is_refused_when_policy_version_changed(repo):
    repo.review = True
    row = repo.add(
        status="pending", version=2, description="Changed after review", submitted_by="user-2"
    )

    with pytest.raises(HTTPException) as refused:
        policies.approve_policy(
            make_user("user-1"), WORKSPACE, row["id"], "looks good", expected_version=1
        )

    assert refused.value.status_code == 409
    assert repo.rows[row["id"]]["status"] == "pending"
    assert repo.actions == []


def test_stale_rejection_is_refused_when_policy_version_changed(repo):
    repo.review = True
    row = repo.add(
        status="pending", version=2, description="Changed after review", submitted_by="user-2"
    )

    with pytest.raises(HTTPException) as refused:
        policies.reject_policy(
            make_user("user-1"), WORKSPACE, row["id"], "needs fixes", expected_version=1
        )

    assert refused.value.status_code == 409
    assert repo.rows[row["id"]]["status"] == "pending"
    assert repo.actions == []


def test_stale_update_is_refused_instead_of_overwriting(repo):
    row = repo.add(status="active", version=2, description="Admin security clause")

    with pytest.raises(HTTPException) as refused:
        policies.update_policy(
            make_user("user-2"),
            WORKSPACE,
            row["id"],
            update_payload(name="Renamed", description="Old text", expected_version=1),
        )

    assert refused.value.status_code == 409
    assert repo.rows[row["id"]]["description"] == "Admin security clause"
    assert repo.rows[row["id"]]["version"] == 2
    assert repo.actions == []


def test_update_cannot_undo_a_concurrent_turn_off(repo):
    row = repo.add(status="active", version=1, description="Original")
    original_get_review = repo.get_review_enabled

    def turn_off_mid_save(client, workspace_id):
        # Simulate an admin turning the policy off between the save's read and write.
        repo.rows[row["id"]]["status"] = "inactive"
        return original_get_review(client, workspace_id)

    repo.get_review_enabled = turn_off_mid_save

    with pytest.raises(HTTPException) as refused:
        policies.update_policy(
            make_user("user-2"),
            WORKSPACE,
            row["id"],
            update_payload(description="Member edit", expected_version=1),
        )

    assert refused.value.status_code == 409
    assert repo.rows[row["id"]]["status"] == "inactive"
    assert repo.rows[row["id"]]["description"] == "Original"
    assert repo.actions == []
