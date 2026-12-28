from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from policydesk_api.core import permissions
from policydesk_api.schemas.policy import PolicyBulkInput
from policydesk_api.services import policies
from tests.unit.test_admin_permissions import WORKSPACE, make_user

ID = str(uuid4())
STAMP = "2026-12-27T12:00:00.123456Z"


def request(action, items):
    return PolicyBulkInput.model_validate({"action": action, "items": items})


@pytest.mark.parametrize(
    ("action", "items"),
    [
        ("activate", []),
        ("activate", [{"id": str(uuid4())} for _ in range(201)]),
        ("deactivate", [{"id": ID}, {"id": ID.upper()}]),
        ("approve", [{"id": ID}]),
        ("delete", [{"id": ID}]),
        ("delete", [{"id": ID, "updatedAt": "2026-12-27"}]),
        ("delete", [{"id": ID, "updatedAt": 123}]),
    ],
)
def test_invalid_batch(action, items):
    with pytest.raises(ValidationError):
        request(action, items)


def test_maximum_batch():
    assert len(request("activate", [{"id": str(uuid4())} for _ in range(200)]).items) == 200


@pytest.mark.parametrize("role", ["reviewer", "security_admin", "owner"])
def test_permissions_before_workspace_read(monkeypatch, role):
    monkeypatch.setattr(
        permissions, "get_membership_row", lambda *_: {"status": "active", "role": role}
    )
    reads = []
    monkeypatch.setattr(
        policies.repository,
        "get_bulk_policy_rows",
        lambda client, workspace, ids: reads.append((workspace, ids)) or [],
    )
    payload = request("delete", [{"id": ID, "updatedAt": STAMP}])
    if role == "reviewer":
        with pytest.raises(HTTPException) as exc:
            policies.bulk_change(make_user(), WORKSPACE, payload)
        assert exc.value.status_code == 403
        assert not reads
    else:
        assert policies.bulk_change(make_user(), WORKSPACE, payload) == [
            {"id": ID, "result": "not_found"}
        ]
        assert reads == [(WORKSPACE, [ID])]


@pytest.mark.parametrize("action", ["activate", "deactivate"])
def test_switch_never_advances_review(monkeypatch, action):
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *_: None)
    rows = [{"id": str(uuid4()), "status": state} for state in ("draft", "pending", "rejected")]
    monkeypatch.setattr(policies.repository, "get_bulk_policy_rows", lambda *_: rows)
    monkeypatch.setattr(
        policies.repository, "apply_policy_changes", lambda *_: pytest.fail("unexpected write")
    )
    payload = request(action, [{"id": row["id"]} for row in rows])
    assert policies.bulk_change(make_user(), WORKSPACE, payload) == [
        {"id": row["id"], "result": "not_approved"} for row in rows
    ]


@pytest.fixture
def bulk_rows(monkeypatch):
    rows = [{"id": ID, "status": "inactive", "updated_at": STAMP, "name": "Private rule"}]
    monkeypatch.setattr(policies, "require_security_admin_or_owner", lambda *_: None)
    monkeypatch.setattr(policies, "get_admin_client", object)
    monkeypatch.setattr(policies.repository, "get_bulk_policy_rows", lambda *_: rows)
    monkeypatch.setattr(policies.policy_reading, "request_reads_for_policies", lambda *_, **__: 0)
    monkeypatch.setattr(policies.notifications, "record_event", lambda *_, **__: None)
    return rows


@pytest.mark.parametrize("action", ["activate", "deactivate"])
def test_switch_checks_supplied_revision_even_for_noop(monkeypatch, bulk_rows, action):
    monkeypatch.setattr(
        policies.repository, "apply_policy_changes", lambda *_: pytest.fail("unexpected write")
    )
    payload = request(action, [{"id": ID, "updatedAt": "2026-12-27T12:00:00.123455Z"}])
    assert policies.bulk_change(make_user(), WORKSPACE, payload) == [
        {"id": ID, "result": "changed_since_read"}
    ]


def test_failed_items_log_only_failed_ids(monkeypatch, caplog, bulk_rows):
    success = str(uuid4())
    bulk_rows.append(dict(bulk_rows[0], id=success))
    outcomes = [{"id": ID, "result": "failed"}, {"id": success, "result": "changed"}]
    monkeypatch.setattr(policies.repository, "apply_policy_changes", lambda *_: outcomes)
    payload = request("activate", [{"id": ID}, {"id": success}])
    assert policies.bulk_change(make_user(), WORKSPACE, payload) == outcomes
    assert ID in caplog.text
    assert success not in caplog.text
    assert "Private rule" not in caplog.text
    assert make_user().name not in caplog.text


def bulk_sql():
    migrations = Path(__file__).parents[2] / "supabase" / "migrations"
    return " ".join((migrations / "20270105000000_policy_bulk.sql").read_text().lower().split())


def test_workspace_is_locked_before_membership_and_policies():
    sql = bulk_sql()
    assert (
        sql.index("from public.workspaces")
        < sql.index("for key share;")
        < sql.index("from public.workspace_memberships")
        < sql.index("for update;")
    )


def test_item_warning_reports_only_sqlstate():
    handler = bulk_sql().split("exception when others then")[1]
    warning = handler.split(";")[0].strip()
    assert warning.startswith("raise warning ")
    assert warning.endswith(", sqlstate")
    assert "sqlerrm" not in warning
