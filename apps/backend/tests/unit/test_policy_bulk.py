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
