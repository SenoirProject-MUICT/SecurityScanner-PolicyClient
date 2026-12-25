"""The server records policy activity for each real change, using the acting user's local date."""

from datetime import date

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from policydesk_api.schemas import policy as policy_schemas
from policydesk_api.schemas.policy import PolicyInput, PolicyUpdateInput
from policydesk_api.services import policies
from tests.unit.conftest import make_user

WORKSPACE = "workspace-1"
# 2026-12-11 18:30 UTC is 2026-12-12 01:30 in Asia/Bangkok: the local date is already tomorrow.
# Input validation is pinned to 2026-12-13 so the local dates below are all plausible (±1 day).
BANGKOK_UTC_TODAY = "2026-12-11"
BANGKOK_LOCAL_TODAY = "2026-12-12"
BANGKOK_LOCAL_TOMORROW = "2026-12-13"


class FakePolicyRepository:
    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.events: list[dict] = []
        self.activities: list[dict] = []
        self.review = False
        self.admins = 1
        self.conflict = False
        self.activity_error: Exception | None = None

    def add(self, **overrides) -> dict:
        row = {
            "id": f"policy-{len(self.rows) + 1}",
            "workspace_id": WORKSPACE,
            "name": "Passwords",
            "description": "Rotate",
            "labels": [],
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

    def create_policy_row(self, client, values, required_labels=()):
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
        row = self.rows[policy_id]
        if self.conflict or row["status"] not in from_statuses or row["version"] != version:
            return None
        row.update(values)
        return dict(row)

    def delete_policy_row(self, client, policy_id, workspace_id):
        return self.rows.pop(policy_id, None) is not None

    def create_approval_event_row(self, admin, values):
        self.events.append(values)

    def create_activity_row(
        self, client, workspace_id, owner_id, policy_id, policy_name, activity_type
    ):
        if self.activity_error is not None:
            raise self.activity_error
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

    @property
    def actions(self):
        return [event["action"] for event in self.events]

    @property
    def activity_types(self):
        return [row["activity_type"] for row in self.activities]


@pytest.fixture
def repo(monkeypatch):
    fake = FakePolicyRepository()
    monkeypatch.setattr(policies, "repository", fake)
    monkeypatch.setattr(policies, "get_admin_client", object)
    monkeypatch.setattr(policies, "require_reviewer_or_above", lambda *args: None)
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *args: None)
    return fake


@pytest.fixture(autouse=True)
def pinned_utc_today(monkeypatch):
    """Freeze both clocks, so date-boundary tests do not depend on the wall clock."""
    monkeypatch.setattr(policy_schemas, "_utc_today", lambda: date(2026, 12, 13), raising=False)
    monkeypatch.setattr(policies, "_utc_today", lambda: BANGKOK_UTC_TODAY, raising=False)


def payload(**overrides) -> PolicyInput:
    values = {"name": "Passwords", "description": "Rotate", "status": "active"}
    values.update(overrides)
    return PolicyInput(**values)


def update_payload(expected_version: int = 1, **overrides) -> PolicyUpdateInput:
    values = {
        "name": "Passwords",
        "description": "Rotate",
        "status": "active",
        "expected_version": expected_version,
    }
    values.update(overrides)
    return PolicyUpdateInput(**values)


def test_a_failed_activity_write_does_not_fail_the_create(repo):
    # The change is durable by the time the entry is written; a failed entry must not
    # make the user believe their policy was not created, nor skip its approval event.
    repo.activity_error = RuntimeError("activity table unavailable")

    policy = policies.create_policy(
        make_user(), WORKSPACE, payload(status="active", local_date="2026-12-13")
    )

    assert policy["status"] == "active"
    assert repo.activity_types == []
    assert repo.actions == ["published"]


def test_a_failed_activity_write_does_not_fail_the_approval(repo):
    # The approval event carries the approver, note and self-approved flag; it must be
    # recorded even when the activity entry cannot be. Approving a future-dated policy
    # is the case that tries to write the entry before the approval event.
    repo.review, repo.admins = True, 2
    repo.activity_error = RuntimeError("activity table unavailable")
    row = repo.add(status="pending", submitted_by="user-2", effective_from="2026-12-14")

    policy = policies.approve_policy(
        make_user(), WORKSPACE, row["id"], "ok", 1, local_date="2026-12-13"
    )

    assert policy["status"] == "active"
    assert repo.activity_types == []
    assert repo.actions == ["approved"]
    assert repo.events[-1]["note"] == "ok"
    assert repo.events[-1]["self_approved"] is False


def test_a_failed_activity_write_does_not_fail_the_removal(repo):
    repo.activity_error = RuntimeError("activity table unavailable")
    row = repo.add(status="active", name="Retire me")

    policies.delete_policy(make_user(), WORKSPACE, row["id"])

    assert row["id"] not in repo.rows
    assert repo.activity_types == []


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        ({"status": "draft"}, ["added", "draft"]),
        ({"status": "active"}, ["added"]),
        ({"status": "active", "effective_from": "2026-12-14"}, ["added", "scheduled"]),
        ({"status": "active", "effective_from": "2026-12-13"}, ["added"]),
    ],
)
def test_creating_a_policy_records_added_and_its_status(repo, values, expected):
    policy = policies.create_policy(
        make_user(), WORKSPACE, payload(local_date="2026-12-13", **values)
    )

    assert repo.activity_types == expected
    assert policy["id"] == repo.activities[0]["policy_id"]
    assert repo.activities[0]["policy_name"] == "Passwords"


def test_a_policy_starting_on_the_users_local_today_is_not_scheduled(repo):
    # Bangkok after midnight: the server's UTC date is still yesterday, but the user's is not.
    policy = policies.create_policy(
        make_user(),
        WORKSPACE,
        payload(
            status="active",
            effective_from=BANGKOK_LOCAL_TODAY,
            local_date=BANGKOK_LOCAL_TODAY,
        ),
    )

    assert policy["status"] == "active"
    assert repo.activity_types == ["added"]


def test_without_a_local_date_the_server_falls_back_to_its_own_date(repo):
    # The same save without a local date keeps the old behaviour: the server's UTC date decides.
    policies.create_policy(
        make_user(), WORKSPACE, payload(status="active", effective_from=BANGKOK_LOCAL_TODAY)
    )

    assert repo.activity_types == ["added", "scheduled"]


@pytest.mark.parametrize("bad_date", ["2026-12-13T00:00:00", "13/12/2026", "yesterday"])
def test_a_malformed_local_date_is_refused(repo, bad_date):
    with pytest.raises(ValidationError):
        payload(local_date=bad_date)


@pytest.mark.parametrize("far_date", ["2026-12-11", "2026-12-15", "2020-01-01"])
def test_an_implausible_local_date_falls_back_to_the_servers_date(repo, far_date):
    # Input validation is pinned to 2026-12-13, so these are well-formed but implausible.
    # The date only affects a history label, so the change stands and the server's own
    # UTC date (pinned to 2026-12-11) decides, as when no date is sent at all.
    policy = policies.create_policy(
        make_user(),
        WORKSPACE,
        payload(status="active", effective_from=BANGKOK_LOCAL_TODAY, local_date=far_date),
    )

    assert policy["status"] == "active"
    assert repo.activity_types == ["added", "scheduled"]


def test_activity_rows_carry_the_acting_user(repo):
    policies.create_policy(make_user("user-2", "Sam"), WORKSPACE, payload(local_date="2026-12-13"))

    assert [row["owner_id"] for row in repo.activities] == ["user-2"]
    assert {row["workspace_id"] for row in repo.activities} == {WORKSPACE}


def test_editing_records_the_new_status_but_not_the_old_one(repo):
    row = repo.add(status="draft")

    policies.update_policy(
        make_user(),
        WORKSPACE,
        row["id"],
        update_payload(status="draft", local_date="2026-12-13"),
    )

    assert repo.activity_types == ["draft"]


def test_editing_a_draft_into_a_future_policy_records_scheduled(repo):
    row = repo.add(status="draft")

    policies.update_policy(
        make_user(),
        WORKSPACE,
        row["id"],
        update_payload(status="active", effective_from="2026-12-14", local_date="2026-12-13"),
    )

    assert repo.activity_types == ["scheduled"]


def test_editing_without_material_changes_records_nothing(repo):
    row = repo.add(status="active")

    policies.update_policy(
        make_user(),
        WORKSPACE,
        row["id"],
        update_payload(status="active", local_date="2026-12-13"),
    )

    assert repo.activity_types == []


def test_a_conflicting_edit_records_no_activity(repo):
    repo.conflict = True
    row = repo.add(status="draft")

    with pytest.raises(HTTPException) as refused:
        policies.update_policy(
            make_user(),
            WORKSPACE,
            row["id"],
            update_payload(status="draft", expected_version=2, local_date="2026-12-13"),
        )

    assert refused.value.status_code == 409
    assert repo.activity_types == []


def test_removing_a_policy_records_removed_with_its_name(repo):
    row = repo.add(status="active", name="Retire me")

    policies.delete_policy(make_user("user-2", "Sam"), WORKSPACE, row["id"])

    assert repo.activity_types == ["removed"]
    assert repo.activities[0]["policy_name"] == "Retire me"
    assert repo.activities[0]["owner_id"] == "user-2"
    assert row["id"] not in repo.rows


def test_removing_a_missing_policy_records_nothing(repo):
    with pytest.raises(HTTPException) as refused:
        policies.delete_policy(make_user(), WORKSPACE, "missing")

    assert refused.value.status_code == 404
    assert repo.activity_types == []


def test_turning_a_policy_on_records_scheduled_only_when_it_starts_later(repo):
    row = repo.add(status="inactive", effective_from="2026-12-14")

    policies.set_policy_status(
        make_user(), WORKSPACE, row["id"], "active", local_date=BANGKOK_LOCAL_TODAY
    )

    assert repo.activity_types == ["scheduled"]


def test_turning_on_a_policy_starting_local_today_records_nothing(repo):
    # Bangkok after midnight: the UTC fallback would call this scheduled; the local date must not.
    row = repo.add(status="inactive", effective_from=BANGKOK_LOCAL_TODAY)

    policies.set_policy_status(
        make_user(), WORKSPACE, row["id"], "active", local_date=BANGKOK_LOCAL_TODAY
    )

    assert repo.activity_types == []


def test_turning_a_policy_off_records_nothing(repo):
    row = repo.add(status="active")

    policies.set_policy_status(
        make_user(), WORKSPACE, row["id"], "inactive", local_date=BANGKOK_LOCAL_TODAY
    )

    assert repo.activity_types == []


def test_setting_the_current_status_records_nothing(repo):
    row = repo.add(status="active")

    policies.set_policy_status(
        make_user(), WORKSPACE, row["id"], "active", local_date=BANGKOK_LOCAL_TODAY
    )

    assert repo.activity_types == []


def test_approving_a_future_policy_records_scheduled(repo):
    repo.review, repo.admins = True, 2
    row = repo.add(status="pending", submitted_by="user-2", effective_from="2026-12-14")

    policies.approve_policy(
        make_user(), WORKSPACE, row["id"], "ok", 1, local_date=BANGKOK_LOCAL_TODAY
    )

    assert repo.activity_types == ["scheduled"]


def test_approving_a_policy_starting_local_today_records_nothing(repo):
    # Bangkok after midnight: the UTC fallback would call this scheduled; the local date must not.
    repo.review, repo.admins = True, 2
    row = repo.add(status="pending", submitted_by="user-2", effective_from=BANGKOK_LOCAL_TODAY)

    policies.approve_policy(
        make_user(), WORKSPACE, row["id"], "ok", 1, local_date=BANGKOK_LOCAL_TODAY
    )

    assert repo.activity_types == []


def test_publishing_a_future_policy_records_scheduled(repo):
    row = repo.add(status="draft", effective_from=BANGKOK_LOCAL_TOMORROW)

    policies.publish_policy(make_user(), WORKSPACE, row["id"], local_date=BANGKOK_LOCAL_TODAY)

    assert repo.activity_types == ["scheduled"]


def test_publishing_a_policy_starting_local_today_records_nothing(repo):
    # Bangkok after midnight: the UTC fallback would call this scheduled; the local date must not.
    row = repo.add(status="draft", effective_from=BANGKOK_LOCAL_TODAY)

    policies.publish_policy(make_user(), WORKSPACE, row["id"], local_date=BANGKOK_LOCAL_TODAY)

    assert repo.activity_types == []
