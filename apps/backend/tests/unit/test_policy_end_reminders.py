"""Unit tests for the daily policy end-date reminder job (KAN-73)."""

from datetime import date
from uuid import uuid4

import pytest

from policydesk_api.jobs import policy_end_reminders as job
from policydesk_api.jobs import runner
from policydesk_api.repositories import policies as policy_repo
from policydesk_api.services import notifications
from policydesk_api.services.notification_catalogue import CATALOGUE, render


def _policy(
    *,
    policy_id: str | None = None,
    workspace_id: str | None = None,
    owner_id: str | None = None,
    name: str = "Access reviews every quarter",
    effective_until: str = "2027-01-10",
) -> dict:
    return {
        "id": policy_id or str(uuid4()),
        "workspace_id": workspace_id or str(uuid4()),
        "owner_id": owner_id,
        "name": name,
        "effective_until": effective_until,
    }


def _stub_job(monkeypatch, rows, memberships=None):
    memberships = memberships or {}
    author_calls = []
    admin_calls = []
    seen_dates = []
    membership_lookups = []

    monkeypatch.setattr(job, "get_admin_client", lambda: object())

    def fake_list(client, dates):
        seen_dates.extend(dates)
        return rows

    def fake_membership(client, workspace_id, user_id):
        membership_lookups.append((workspace_id, user_id))
        return memberships.get((workspace_id, user_id))

    def fake_notify(user_id, type, data=None, **kwargs):
        author_calls.append({"user_id": user_id, "type": type, "data": data, **kwargs})
        return True

    def fake_notify_workspace(workspace_id, type, actor_id=None, data=None, **kwargs):
        admin_calls.append(
            {
                "workspace_id": workspace_id,
                "type": type,
                "actor_id": actor_id,
                "data": data,
                **kwargs,
            }
        )
        return 1

    monkeypatch.setattr(job.policy_repo, "list_policies_ending_on", fake_list)
    monkeypatch.setattr(job, "get_membership_row", fake_membership)
    monkeypatch.setattr(job.notifications, "notify", fake_notify)
    monkeypatch.setattr(job.notifications, "notify_workspace", fake_notify_workspace)
    return author_calls, admin_calls, seen_dates, membership_lookups


def test_catalogue_exposes_policy_ending_soon_as_admin_rule():
    kind = CATALOGUE["workspace.policy_ending_soon"]
    assert kind.category == "workspace"
    assert kind.personal is False
    assert kind.allowed_roles == ("owner", "security_admin")
    assert kind.default_roles == ("owner", "security_admin")
    assert "workspace.policy_ending_soon" in notifications.WORKSPACE_RULE_TYPES

    ws_id = str(uuid4())
    policy_id = str(uuid4())
    title, body, link = render(
        kind,
        {
            "workspace_id": ws_id,
            "policy_id": policy_id,
            "end_date": "10 Jan 2027",
            "policy": "Access reviews every quarter",
        },
    )
    assert title == "Policy ends 10 Jan 2027: “Access reviews every quarter”"
    assert body == "Edit it to choose a new end date, or let it end."
    assert link == f"/{ws_id}/policies/{policy_id}"


def test_job_is_registered_daily_on_runner():
    matching = [entry for entry in runner.JOBS if entry.name == "policy_end_reminders"]
    assert len(matching) == 1
    assert matching[0].hour is not None


@pytest.mark.parametrize(
    ("days_left", "expected"),
    [
        (15, None),
        (14, 14),
        (13, 14),
        (12, 14),
        (11, None),
        (2, None),
        (1, 1),
        (0, 1),
        (-1, None),
    ],
)
def test_milestone_windows_cover_missed_days_only(days_left, expected):
    assert job.milestone_for(days_left) == expected


def test_format_end_date_and_truncates_long_policy_names():
    assert job.format_end_date(date(2027, 1, 10)) == "10 Jan 2027"
    assert job.format_end_date(date(2027, 1, 5)) == "5 Jan 2027"

    long_name = "Quarterly security access review " * 8
    short = job.format_policy_name(long_name, "10 Jan 2027")
    rendered = f"Policy ends 10 Jan 2027: “{short}”"
    assert len(rendered) <= 140
    assert short.endswith("…")

    assert job.format_policy_name("  Keep   secrets\nout  ", "10 Jan 2027") == "Keep secrets out"
    assert job.format_policy_name("", "10 Jan 2027") == "Untitled policy"
    assert job.format_policy_name("{not_a_key}", "10 Jan 2027") == "{not_a_key}"


def test_queries_only_exact_active_reminder_dates():
    captured = {}

    class Query:
        def select(self, columns):
            captured["columns"] = columns
            return self

        def eq(self, field, value):
            captured[f"eq_{field}"] = value
            return self

        def in_(self, field, values):
            captured[f"in_{field}"] = values
            return self

        def order(self, field):
            captured["order"] = field
            return self

        def gt(self, field, value):
            return self

        def limit(self, size):
            return self

        def execute(self):
            return type("Resp", (), {"data": []})()

    class Client:
        def table(self, name):
            captured["table"] = name
            return Query()

    assert policy_repo.list_policies_ending_on(Client(), ["2026-12-28", "2026-12-27"]) == []
    assert captured["table"] == "policies"
    assert captured["columns"] == "id,workspace_id,owner_id,name,effective_until"
    assert captured["eq_status"] == "active"
    assert captured["in_effective_until"] == ["2026-12-27", "2026-12-28"]
    assert policy_repo.list_policies_ending_on(Client(), []) == []


def test_author_who_can_edit_gets_author_copy_and_no_admin_duplicate(monkeypatch):
    ws, author, policy_id = str(uuid4()), str(uuid4()), str(uuid4())
    row = _policy(
        policy_id=policy_id, workspace_id=ws, owner_id=author, effective_until="2027-01-10"
    )
    author_calls, admin_calls, seen_dates, _ = _stub_job(
        monkeypatch, [row], {(ws, author): {"role": "security_admin", "status": "active"}}
    )

    sent = job.send_reminders(today=date(2026, 12, 27))

    assert sent == 2
    assert set(seen_dates) == {"2026-12-27", "2026-12-28", "2027-01-08", "2027-01-09", "2027-01-10"}
    assert len(author_calls) == 1
    assert author_calls[0]["user_id"] == author
    assert author_calls[0]["body"] == job.AUTHOR_EDITOR_BODY
    assert author_calls[0]["dedupe_key"] == f"policy-end:{policy_id}:2027-01-10:14"
    assert len(admin_calls) == 1
    assert admin_calls[0]["exclude_user_ids"] == {author}
    assert admin_calls[0]["dedupe_key"] == f"policy-end:{policy_id}:2027-01-10:14"
    assert admin_calls[0]["data"] == {
        "policy_id": policy_id,
        "policy": "Access reviews every quarter",
        "end_date": "10 Jan 2027",
        "effective_until": "2027-01-10",
        "days_before": 14,
    }


def test_reviewer_author_gets_readonly_copy_and_former_author_gets_nothing(monkeypatch):
    ws, reviewer, former, p1, p2 = [str(uuid4()) for _ in range(5)]
    rows = [
        _policy(policy_id=p1, workspace_id=ws, owner_id=reviewer, effective_until="2027-01-10"),
        _policy(policy_id=p2, workspace_id=ws, owner_id=former, effective_until="2027-01-10"),
    ]
    author_calls, admin_calls, _, _ = _stub_job(
        monkeypatch,
        rows,
        {
            (ws, reviewer): {"role": "reviewer", "status": "active"},
            (ws, former): {"role": "security_admin", "status": "disabled"},
        },
    )

    sent = job.send_reminders(today=date(2026, 12, 29))

    assert sent == 3
    assert [c["user_id"] for c in author_calls] == [reviewer]
    assert author_calls[0]["body"] == job.AUTHOR_READONLY_BODY
    assert author_calls[0]["dedupe_key"] == f"policy-end:{p1}:2027-01-10:14"
    assert [c["dedupe_key"] for c in admin_calls] == [
        f"policy-end:{p1}:2027-01-10:14",
        f"policy-end:{p2}:2027-01-10:14",
    ]


def test_missed_days_and_new_end_date_produce_expected_keys(monkeypatch):
    ws, p_id = str(uuid4()), str(uuid4())
    # Day 12 (2 days late for 14-day), Day 0 (last day for 1-day), and Day 11 (outside window).
    rows = [
        _policy(policy_id=p_id, workspace_id=ws, owner_id=None, effective_until="2027-01-08"),
        _policy(policy_id=p_id, workspace_id=ws, owner_id=None, effective_until="2026-12-27"),
        _policy(policy_id=p_id, workspace_id=ws, owner_id=None, effective_until="2027-01-07"),
    ]
    _, admin_calls, _, _ = _stub_job(monkeypatch, rows)

    job.send_reminders(today=date(2026, 12, 27))

    assert [c["dedupe_key"] for c in admin_calls] == [
        f"policy-end:{p_id}:2027-01-08:14",
        f"policy-end:{p_id}:2026-12-27:1",
    ]


def test_caches_author_membership_lookup_per_workspace_and_user(monkeypatch):
    ws, author = str(uuid4()), str(uuid4())
    rows = [
        _policy(workspace_id=ws, owner_id=author, effective_until="2027-01-10"),
        _policy(workspace_id=ws, owner_id=author, effective_until="2026-12-28"),
    ]
    _, _, _, lookups = _stub_job(
        monkeypatch, rows, {(ws, author): {"role": "owner", "status": "active"}}
    )

    job.send_reminders(today=date(2026, 12, 27))

    assert lookups == [(ws, author)]
