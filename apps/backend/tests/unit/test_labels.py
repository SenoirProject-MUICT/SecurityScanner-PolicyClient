"""Unit tests for label name rules and service error handling."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException
from postgrest.exceptions import APIError
from pydantic import ValidationError

from policydesk_api.api.v1.routes.labels import LabelInput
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


def _label_row(**values) -> dict:
    return {
        "id": "label-1",
        "workspace_id": "ws-1",
        "name": "Privacy",
        "color": "purple",
        "description": "Personal data.",
        "created_at": "2026-09-04T00:00:00+00:00",
        **values,
    }


def _allow_writes(monkeypatch) -> None:
    monkeypatch.setattr(service, "require_security_admin_or_owner", MagicMock())
    monkeypatch.setattr(service, "get_admin_client", MagicMock())


def test_a_saved_label_is_returned_with_its_colour_and_description(monkeypatch):
    _allow_writes(monkeypatch)
    create = MagicMock(return_value=_label_row())
    monkeypatch.setattr(service.repository, "create_label_row", create)

    label = service.create_label(
        _user(), "ws-1", "Privacy", color="purple", description="  Personal data.  "
    )

    assert (label["color"], label["description"]) == ("purple", "Personal data.")
    assert create.call_args.kwargs == {"color": "purple", "description": "Personal data."}


def test_a_name_only_edit_leaves_colour_and_description_alone(monkeypatch):
    _allow_writes(monkeypatch)
    rename = MagicMock(return_value=_label_row())
    monkeypatch.setattr(service.repository, "rename_label_row", rename)

    service.update_label(_user(), "ws-1", "label-1", "Privacy")

    assert rename.call_args.kwargs == {
        "color": None,
        "description": None,
        "actor_id": "user-1",
        "actor_name": "Member",
    }


@pytest.mark.parametrize("description", ["x" * 141, "  " + "ก" * 141])
def test_a_long_description_is_refused_before_any_database_call(monkeypatch, description):
    require = MagicMock()
    monkeypatch.setattr(service, "require_security_admin_or_owner", require)

    for call in (
        lambda: service.create_label(_user(), "ws-1", "Privacy", description=description),
        lambda: service.update_label(
            _user(), "ws-1", "label-1", "Privacy", description=description
        ),
    ):
        with pytest.raises(HTTPException) as error:
            call()
        assert (error.value.status_code, error.value.detail) == (
            422,
            "Use 140 characters or fewer.",
        )
    require.assert_not_called()


@pytest.mark.parametrize("values", [{"color": "sage"}, {"color": "#ff0000"}, {"description": "\0"}])
def test_the_request_refuses_unknown_colours_and_nul_characters(values):
    with pytest.raises(ValidationError):
        LabelInput(name="Privacy", **values)


def test_the_request_accepts_the_seven_colours_and_a_name_alone():
    for color in ["green", "teal", "blue", "purple", "rose", "amber", "grey"]:
        assert LabelInput(name="Privacy", color=color).color == color
    plain = LabelInput(name="Privacy")
    assert (plain.color, plain.description) == (None, None)
