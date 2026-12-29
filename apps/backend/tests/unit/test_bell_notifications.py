"""Unit tests for B1 bell notifications and neutral notification events (KAN-120)."""

from uuid import uuid4

from policydesk_api.schemas.policy import PolicyBulkInput, PolicyInput, PolicyUpdateInput
from policydesk_api.services import notification_catalogue as catalogue
from policydesk_api.services import notifications, policies, repository_sync, scan_import
from tests.unit.conftest import make_user
from tests.unit.test_policy_status_rules import FakePolicyRepository


def test_obsolete_rules_are_removed_and_new_rules_match_plan_defaults():
    assert "workspace.pr_needs_attention" not in catalogue.CATALOGUE
    assert "workspace.pr_opened" not in catalogue.CATALOGUE
    assert "workspace.pr_needs_attention" not in notifications.WORKSPACE_RULE_TYPES
    assert "workspace.pr_opened" not in notifications.WORKSPACE_RULE_TYPES

    blocked = catalogue.CATALOGUE["workspace.scan_blocked"]
    assert blocked.category == "workspace"
    assert blocked.personal is False
    assert blocked.allowed_roles == ("owner", "security_admin", "reviewer")
    assert blocked.default_roles == ("owner", "security_admin")
    assert "workspace.scan_blocked" in notifications.WORKSPACE_RULE_TYPES

    waiting = catalogue.CATALOGUE["workspace.policy_waiting_approval"]
    assert waiting.category == "workspace"
    assert waiting.personal is False
    assert waiting.allowed_roles == ("owner", "security_admin")
    assert waiting.default_roles == ("owner", "security_admin")
    assert "workspace.policy_waiting_approval" in notifications.WORKSPACE_RULE_TYPES

    changed = catalogue.CATALOGUE["workspace.policy_changed"]
    assert changed.category == "workspace"
    assert changed.personal is False
    assert changed.allowed_roles == ("owner", "security_admin", "reviewer")
    assert changed.default_roles == ()
    assert "workspace.policy_changed" in notifications.WORKSPACE_RULE_TYPES

    for event_type in (
        "workspace.policy_approved",
        "workspace.policy_rejected",
        "workspace.scan_review_assigned",
    ):
        kind = catalogue.CATALOGUE[event_type]
        assert kind.category == "workspace"
        assert kind.personal is True
        assert event_type not in notifications.WORKSPACE_RULE_TYPES


def test_catalogue_copy_and_direct_subject_links():
    ws_id, repo_id, mr_id, scan_id, policy_id, review_id = [str(uuid4()) for _ in range(6)]

    title, body, link = catalogue.render(
        catalogue.CATALOGUE["workspace.scan_blocked"],
        {
            "workspace_id": ws_id,
            "repository_id": repo_id,
            "merge_request_id": mr_id,
            "scan_run_id": scan_id,
            "number": 214,
            "repository": "northwind/payments-api",
        },
    )
    assert title == "A scan blocked pull request #214 in northwind/payments-api"
    assert body == "The scan check failed on GitHub. A new commit starts a new scan."
    assert link == f"/{ws_id}/repositories/{repo_id}/{mr_id}"

    title, body, link = catalogue.render(
        catalogue.CATALOGUE["workspace.policy_changed"],
        {"workspace_id": ws_id, "policy_id": policy_id, "name": "Priya Shah", "policy": "Secrets"},
    )
    assert title == "Priya Shah changed the policy “Secrets”"
    assert body is None
    assert link == f"/{ws_id}/policies/{policy_id}"

    title, body, link = catalogue.render(
        catalogue.CATALOGUE["workspace.policy_waiting_approval"],
        {"workspace_id": ws_id, "policy_id": policy_id, "policy": "Secrets"},
    )
    assert title == "The policy “Secrets” needs your approval"
    assert body is None
    assert link == f"/{ws_id}/policies/{policy_id}"

    title, body, link = catalogue.render(
        catalogue.CATALOGUE["workspace.policy_approved"],
        {"workspace_id": ws_id, "policy_id": policy_id, "name": "Priya Shah", "policy": "Secrets"},
    )
    assert title == "Priya Shah approved your policy “Secrets”"
    assert body is None
    assert link == f"/{ws_id}/policies/{policy_id}"

    title, body, link = catalogue.render(
        catalogue.CATALOGUE["workspace.policy_rejected"],
        {"workspace_id": ws_id, "policy_id": policy_id, "name": "Priya Shah", "policy": "Secrets"},
    )
    assert title == "Priya Shah rejected your policy “Secrets”"
    assert body == "The reason stays in Zentra."
    assert link == f"/{ws_id}/policies/{policy_id}"

    _, _, link = catalogue.render(
        catalogue.CATALOGUE["workspace.scan_review_assigned"],
        {"workspace_id": ws_id, "review_id": review_id},
    )
    assert link == f"/{ws_id}/security-reviews/{review_id}"

    _, _, link = catalogue.render(
        catalogue.CATALOGUE["workspace.github_connection_lost"],
        {"workspace_id": ws_id},
    )
    assert link == f"/{ws_id}/workspace-management?section=integrations"


def test_long_policy_names_and_titles_stay_within_database_limit():
    ws_id, policy_id = str(uuid4()), str(uuid4())
    long_name = "Quarterly security review policy " * 10
    long_actor = "A very long display name " * 5

    title, _, _ = catalogue.render(
        catalogue.CATALOGUE["workspace.policy_rejected"],
        {
            "workspace_id": ws_id,
            "policy_id": policy_id,
            "name": long_actor,
            "policy": long_name,
        },
    )
    assert len(title) <= 140
    assert title.endswith("…") or title.endswith("”")


def test_privacy_filter_strips_forbidden_fields_and_email_names():
    cleaned = notifications._safe_data(
        {
            "policy_id": "p-1",
            "policy": "Secrets",
            "number": 214,
            "repository": "org/repo",
            "name": "priya@example.com",
            "actor": "Priya Shah",
            "pr_title": "Fix secret leak in auth.py",
            "title": "Secret title",
            "reason": "Too permissive",
            "rejection_reason": "Internal detail",
            "description": "Full policy body",
            "content": "code snippet",
            "path": ".github/workflows/ci.yml",
            "filename": "secrets.py",
            "findings": "2 critical",
            "evidence": "raw line",
            "email": "user@example.com",
            "secret": "shh",
            "token": "tok",
            "nested": {"a": 1},
        }
    )

    assert cleaned == {
        "policy_id": "p-1",
        "policy": "Secrets",
        "number": 214,
        "repository": "org/repo",
        "actor": "Priya Shah",
    }


def _stub_policies(monkeypatch, *, review: bool = False, admins: int = 2, memberships=None):
    fake_repo = FakePolicyRepository()
    fake_repo.review = review
    fake_repo.admins = admins
    monkeypatch.setattr(policies, "repository", fake_repo)
    monkeypatch.setattr(policies, "label_repository", fake_repo)
    monkeypatch.setattr(policies, "get_admin_client", lambda: object())
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *a, **kw: None)
    monkeypatch.setattr(policies, "require_reviewer_or_above", lambda *a, **kw: None)
    monkeypatch.setattr(policies.policy_reading, "request_reads_for_policy", lambda *a, **kw: 0)
    monkeypatch.setattr(policies.policy_reading, "request_reads_for_policies", lambda *a, **kw: 0)

    events = []
    workspace_notices = []
    personal_notices = []
    memberships = memberships or {}

    def fake_record_event(event_type, *, workspace_id=None, **kwargs):
        event_id = f"ev-{len(events) + 1}"
        events.append({"id": event_id, "type": event_type, "workspace_id": workspace_id, **kwargs})
        return event_id

    def fake_notify_workspace(workspace_id, type, actor_id=None, data=None, **kwargs):
        workspace_notices.append(
            {
                "workspace_id": workspace_id,
                "type": type,
                "actor_id": actor_id,
                "data": data,
                **kwargs,
            }
        )
        return 1

    def fake_notify(user_id, type, data=None, **kwargs):
        personal_notices.append({"user_id": user_id, "type": type, "data": data, **kwargs})
        return True

    monkeypatch.setattr(policies.notifications, "record_event", fake_record_event)
    monkeypatch.setattr(policies.notifications, "notify_workspace", fake_notify_workspace)
    monkeypatch.setattr(policies.notifications, "notify", fake_notify)
    monkeypatch.setattr(
        policies, "get_membership_row", lambda client, ws, uid: memberships.get((ws, uid))
    )
    return fake_repo, events, workspace_notices, personal_notices


def test_policy_lifecycle_emits_expected_events_and_respects_privacy(monkeypatch):
    author_id, reviewer_id = str(uuid4()), str(uuid4())
    author = make_user(author_id, "Alex Morgan")
    approver = make_user(reviewer_id, "Priya Shah")
    ws = str(uuid4())
    fake_repo, events, ws_notices, personal_notices = _stub_policies(
        monkeypatch,
        review=True,
        admins=2,
        memberships={
            (ws, author_id): {"user_id": author_id, "role": "security_admin", "status": "active"}
        },
    )

    created = policies.create_policy(
        author,
        ws,
        PolicyInput(name="Secrets in code", description="Never commit keys", status="active"),
    )
    assert created["status"] == "pending"
    assert [n["type"] for n in ws_notices] == ["workspace.policy_waiting_approval"]
    assert ws_notices[0]["actor_id"] == author_id
    assert "description" not in (ws_notices[0]["data"] or {})

    ws_notices.clear()
    events.clear()
    policies.reject_policy(
        approver, ws, created["id"], "Private rejection reason", expected_version=1
    )
    assert [n["type"] for n in personal_notices] == ["workspace.policy_rejected"]
    assert personal_notices[0]["user_id"] == author_id
    assert "Private rejection reason" not in str(personal_notices[0])
    assert "Private rejection reason" not in str(events)

    personal_notices.clear()
    events.clear()
    policies.submit_policy(author, ws, created["id"], "Updated draft", expected_version=1)
    assert [n["type"] for n in ws_notices] == ["workspace.policy_waiting_approval"]
    assert "Updated draft" not in str(ws_notices)

    ws_notices.clear()
    events.clear()
    policies.approve_policy(approver, ws, created["id"], "Looks good", expected_version=1)
    assert [n["type"] for n in personal_notices] == ["workspace.policy_approved"]
    assert [e["type"] for e in events] == [
        "workspace.policy_approved",
        "workspace.policy_published",
    ]
    assert "Looks good" not in str(personal_notices)
    assert "Looks good" not in str(events)


def test_active_policy_edit_uses_one_hour_cooldown_and_skips_labels_only(monkeypatch):
    actor_id = str(uuid4())
    actor = make_user(actor_id, "Priya Shah")
    ws = str(uuid4())
    fake_repo, events, ws_notices, _ = _stub_policies(monkeypatch, review=False)
    fake_repo.list_label_rows = lambda client, workspace_id: [
        {"name": "a"},
        {"name": "b"},
        {"name": "c"},
    ]

    def save_labels(client, policy_id, workspace_id, version, expected, labels, **kw):
        fake_repo.rows[policy_id]["labels"] = labels
        return dict(fake_repo.rows[policy_id])

    fake_repo.update_policy_labels_row = save_labels
    row = fake_repo.add(workspace_id=ws, name="Secrets", status="active", version=1)

    # Label-only edit does not trigger policy_changed.
    policies.update_policy(
        actor,
        ws,
        row["id"],
        PolicyUpdateInput(
            name="Secrets",
            description="Rotate",
            labels=["a", "c"],
            baseLabels=["a", "b"],
            status="active",
            expectedVersion=1,
        ),
    )
    assert events == []
    assert ws_notices == []

    # Content edit triggers policy_changed with a 3600s cooldown.
    policies.update_policy(
        actor,
        ws,
        row["id"],
        PolicyUpdateInput(
            name="Secrets",
            description="Rotate every 30 days",
            labels=["a", "c"],
            status="active",
            expectedVersion=1,
        ),
    )
    assert [e["type"] for e in events] == ["workspace.policy_changed"]
    assert events[0]["cooldown_seconds"] == 3600
    assert [n["type"] for n in ws_notices] == ["workspace.policy_changed"]


def test_policy_deactivation_and_publish_emit_neutral_events_without_bell(monkeypatch):
    actor_id = str(uuid4())
    actor = make_user(actor_id, "Alex Morgan")
    ws = str(uuid4())
    fake_repo, events, ws_notices, personal_notices = _stub_policies(monkeypatch, review=False)
    draft = fake_repo.add(workspace_id=ws, name="Accessible design", status="draft", version=1)

    policies.publish_policy(actor, ws, draft["id"])
    assert [e["type"] for e in events] == ["workspace.policy_published"]
    assert ws_notices == []
    assert personal_notices == []

    events.clear()
    policies.set_policy_status(actor, ws, draft["id"], "inactive")
    assert [e["type"] for e in events] == ["workspace.policy_deactivated"]
    assert ws_notices == []
    assert personal_notices == []

    events.clear()
    changed_id, unchanged_id, failed_id = str(uuid4()), str(uuid4()), str(uuid4())
    fake_repo.get_bulk_policy_rows = lambda *a, **kw: [
        {"id": changed_id, "status": "inactive", "updated_at": "2026-01-01T00:00:00+00:00"},
        {"id": unchanged_id, "status": "active", "updated_at": "2026-01-01T00:00:00+00:00"},
        {"id": failed_id, "status": "inactive", "updated_at": "2026-01-01T00:00:00+00:00"},
    ]
    fake_repo.apply_policy_changes = lambda *a, **kw: [
        {"id": changed_id, "result": "changed"},
        {"id": failed_id, "result": "failed"},
    ]
    policies.bulk_change(
        actor,
        ws,
        PolicyBulkInput(
            action="activate",
            items=[{"id": changed_id}, {"id": unchanged_id}, {"id": failed_id}],
        ),
    )
    assert [e["type"] for e in events] == ["workspace.policy_published"]
    assert events[0]["subject_id"] == changed_id
    assert events[0]["workspace_id"] == ws
    assert ws_notices == []

    events.clear()
    # Simulate get_bulk_policy_rows omitting workspace_id to guard against KeyError.
    p_id = str(uuid4())
    fake_repo.rows[p_id] = {**fake_repo.rows[draft["id"]], "id": p_id, "status": "active"}
    fake_repo.apply_policy_changes = lambda *a, **kw: [{"id": p_id, "result": "changed"}]
    fake_repo.get_bulk_policy_rows = lambda *a, **kw: [
        {"id": p_id, "status": "active", "updated_at": "2026-01-01T00:00:00+00:00"}
    ]
    policies.bulk_change(actor, ws, PolicyBulkInput(action="deactivate", items=[{"id": p_id}]))
    assert [e["type"] for e in events] == ["workspace.policy_deactivated"]
    assert events[0]["workspace_id"] == ws
    assert ws_notices == []


def test_github_connection_lost_event_links_to_integrations(monkeypatch):
    ws_id, conn_id = str(uuid4()), str(uuid4())
    events = []
    notices = []

    monkeypatch.setattr(
        repository_sync.notifications,
        "record_event",
        lambda event_type, **kwargs: events.append({"type": event_type, **kwargs}) or "ev-1",
    )
    monkeypatch.setattr(
        repository_sync.notifications,
        "notify_workspace",
        lambda workspace_id, event_type, **kwargs: (
            notices.append({"workspace_id": workspace_id, "type": event_type, **kwargs}) or 1
        ),
    )

    repository_sync.notify_connection_lost({"id": conn_id, "workspace_id": ws_id})

    expected_link = f"/{ws_id}/workspace-management?section=integrations"
    assert events[0]["link"] == expected_link
    assert events[0]["type"] == "workspace.github_connection_lost"
    assert notices[0]["event_id"] == "ev-1"


def test_scan_blocked_notifier_links_to_pr_or_scan_and_excludes_private_fields(monkeypatch):
    ws_id, repo_id, mr_id, scan_id, event_id = [str(uuid4()) for _ in range(5)]
    sent = []

    monkeypatch.setattr(
        notifications.repo,
        "claim_scan_blocked_event",
        lambda admin, repository_id, run_id, attempt: {
            "event_id": event_id,
            "workspace_id": ws_id,
            "repository_id": repo_id,
            "repository": "northwind/payments-api",
            "number": 214,
            "merge_request_id": mr_id,
            "scan_run_id": scan_id,
        },
    )
    monkeypatch.setattr(notifications, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        notifications,
        "notify_workspace",
        lambda workspace_id, type, actor_id=None, data=None, **kwargs: (
            sent.append({"workspace_id": workspace_id, "type": type, "data": data, **kwargs}) or 1
        ),
    )

    assert notifications.notify_scan_blocked(repo_id, 42, 1) is True
    assert len(sent) == 1
    assert sent[0]["type"] == "workspace.scan_blocked"
    assert sent[0]["event_id"] == event_id
    assert sent[0]["link"] == f"/{ws_id}/repositories/{repo_id}/{mr_id}"
    assert set(sent[0]["data"]) == {
        "repository_id",
        "repository",
        "number",
        "merge_request_id",
        "scan_run_id",
    }

    # Fallback when merge_request_id is missing links to the scan page itself.
    sent.clear()
    monkeypatch.setattr(
        notifications.repo,
        "claim_scan_blocked_event",
        lambda admin, repository_id, run_id, attempt: {
            "event_id": event_id,
            "workspace_id": ws_id,
            "repository_id": repo_id,
            "repository": "northwind/payments-api",
            "number": 214,
            "merge_request_id": None,
            "scan_run_id": scan_id,
        },
    )
    assert notifications.notify_scan_blocked(repo_id, 42, 1) is True
    assert sent[0]["link"] == f"/{ws_id}/repositories/{repo_id}/scans/{scan_id}"

    # Nothing claimed -> nothing sent.
    sent.clear()
    monkeypatch.setattr(notifications.repo, "claim_scan_blocked_event", lambda *a, **kw: None)
    assert notifications.notify_scan_blocked(repo_id, 42, 1) is False
    assert sent == []
    assert hasattr(scan_import, "notifications")


def test_notify_current_blocked_scan_never_raises_and_calls_scan_blocked(monkeypatch):
    repo_id = str(uuid4())
    called = []

    class FakeQuery:
        def __init__(self, rows):
            self._rows = rows

        def table(self, name):
            assert name == "scan_runs"
            return self

        def select(self, columns):
            return self

        def eq(self, field, value):
            return self

        def order(self, field, desc=False):
            return self

        def limit(self, n):
            return self

        def execute(self):
            return type("Resp", (), {"data": self._rows})()

    monkeypatch.setattr(
        notifications,
        "get_admin_client",
        lambda: FakeQuery([{"provider_run_id": 77, "run_attempt": 3}]),
    )
    monkeypatch.setattr(
        notifications,
        "notify_scan_blocked",
        lambda r_id, run_id, attempt: called.append((r_id, run_id, attempt)) or True,
    )
    assert notifications.notify_current_blocked_scan(repo_id, 9) is True
    assert called == [(repo_id, 77, 3)]

    called.clear()
    monkeypatch.setattr(notifications, "get_admin_client", lambda: FakeQuery([]))
    assert notifications.notify_current_blocked_scan(repo_id, 9) is False
    assert called == []

    monkeypatch.setattr(
        notifications,
        "get_admin_client",
        lambda: (_ for _ in ()).throw(RuntimeError("boom")),
    )
    assert notifications.notify_current_blocked_scan(repo_id, 9) is False


def test_purge_expired_deletes_old_notifications_and_notification_events(monkeypatch):
    calls: list[tuple[str, int]] = []
    notif_counts = [2, 1]
    event_counts = [2, 0]

    monkeypatch.setattr(notifications, "get_admin_client", lambda: object())
    monkeypatch.setattr(
        notifications.repo,
        "purge_expired_batch",
        lambda admin, size: calls.append(("notifications", size)) or notif_counts.pop(0),
    )
    monkeypatch.setattr(
        notifications.repo,
        "purge_expired_events_batch",
        lambda admin, size: calls.append(("notification_events", size)) or event_counts.pop(0),
    )

    assert notifications.purge_expired(batch_size=2) == 5
    assert calls == [
        ("notifications", 2),
        ("notifications", 2),
        ("notification_events", 2),
        ("notification_events", 2),
    ]
