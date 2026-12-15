"""Unit tests for label name rules and service error handling."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.services import labels as service


def _user(user_id: str = "user-1", name: str = "Member") -> SimpleNamespace:
    return SimpleNamespace(id=user_id, name=name, supabase=MagicMock())


@pytest.mark.parametrize("raw_name", ["", "   ", "a", "  a  ", "x" * 33, "  " + "x" * 33 + "  "])
def test_invalid_label_lengths_are_rejected_before_any_database_call(monkeypatch, raw_name):
    user = _user()
    require_reviewer_or_above = MagicMock()
    require_security_admin_or_owner = MagicMock()
    monkeypatch.setattr(service, "require_reviewer_or_above", require_reviewer_or_above)
    monkeypatch.setattr(service, "require_security_admin_or_owner", require_security_admin_or_owner)

    with pytest.raises(HTTPException) as create_error:
        service.create_label(user, "ws-1", raw_name)
    assert create_error.value.status_code == 422

    with pytest.raises(HTTPException) as update_error:
        service.update_label(user, "ws-1", "label-1", raw_name)
    assert update_error.value.status_code == 422

    require_reviewer_or_above.assert_not_called()
    require_security_admin_or_owner.assert_not_called()


@pytest.mark.parametrize(
    ("raw_name", "expected"),
    [
        ("  ab  ", "ab"),
        ("x" * 32, "x" * 32),
        ("  Security  ", "Security"),
    ],
)
def test_valid_label_names_are_trimmed(raw_name, expected):
    assert service._clean_name(raw_name) == expected


def test_duplicate_create_maps_unique_violation_to_conflict(monkeypatch):
    user = _user()
    monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
    monkeypatch.setattr(service, "get_admin_client", MagicMock())
    monkeypatch.setattr(
        service.repository,
        "create_label_row",
        MagicMock(side_effect=APIError({"code": "23505", "message": "duplicate key"})),
    )

    with pytest.raises(HTTPException) as error:
        service.create_label(user, "ws-1", "Security")
    assert error.value.status_code == 409


def test_duplicate_rename_maps_unique_violation_to_conflict(monkeypatch):
    user = _user()
    monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
    monkeypatch.setattr(service, "get_admin_client", MagicMock())
    monkeypatch.setattr(
        service.repository,
        "rename_label_row",
        MagicMock(side_effect=APIError({"code": "23505", "message": "duplicate key"})),
    )

    with pytest.raises(HTTPException) as error:
        service.update_label(user, "ws-1", "label-1", "Privacy")
    assert error.value.status_code == 409


def test_rename_of_missing_label_returns_not_found(monkeypatch):
    user = _user()
    monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
    monkeypatch.setattr(service, "get_admin_client", MagicMock())
    monkeypatch.setattr(service.repository, "rename_label_row", MagicMock(return_value=None))

    with pytest.raises(HTTPException) as error:
        service.update_label(user, "ws-1", "label-1", "Safety")
    assert error.value.status_code == 404
