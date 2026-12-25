"""Delete a label in use, merge two labels and choose a label's policies: the service, request and
database-call rules. What the database does with them is in the integration tests."""

from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from postgrest.exceptions import APIError
from pydantic import ValidationError

from policydesk_api.api.v1.routes.labels import LabelPoliciesInput, MergeLabelInput
from policydesk_api.repositories import labels as repository
from policydesk_api.services import labels as service
from tests.unit.conftest import make_user
from tests.unit.test_admin_permissions import forbid_writer

WORKSPACE = "workspace-1"
LABEL, TARGET, POLICY, OTHER_POLICY = (str(uuid4()) for _ in range(4))
ROW = {
    "id": TARGET,
    "workspace_id": WORKSPACE,
    "name": "Privacy",
    "color": "purple",
    "description": "Personal data.",
    "owner_id": "user-1",
    "created_by": "Ada",
    "created_at": "2026-01-01T00:00:00+00:00",
}


@pytest.fixture
def writer(monkeypatch):
    monkeypatch.setattr(service, "require_security_admin_or_owner", lambda *args: None)
    monkeypatch.setattr(service, "get_admin_client", object)


def stored(monkeypatch, name: str, result) -> MagicMock:
    call = MagicMock(return_value=result)
    monkeypatch.setattr(service.repository, name, call)
    return call


CHANGES = {
    "delete": lambda user: service.delete_label(user, WORKSPACE, LABEL, remove_from_policies=True),
    "merge": lambda user: service.merge_label(user, WORKSPACE, LABEL, TARGET),
    "choose": lambda user: service.set_label_policies(user, WORKSPACE, LABEL, [POLICY], []),
}


@pytest.mark.parametrize("change", CHANGES)
def test_a_reviewer_is_refused_before_any_write(monkeypatch, change):
    monkeypatch.setattr(service, "require_security_admin_or_owner", forbid_writer)
    monkeypatch.setattr(service, "get_admin_client", MagicMock(side_effect=AssertionError))

    with pytest.raises(HTTPException) as refused:
        CHANGES[change](make_user())

    assert refused.value.status_code == 403


@pytest.mark.parametrize(
    ("change", "call"),
    [
        ("delete", "delete_label_row"),
        ("merge", "merge_label_row"),
        ("choose", "set_label_policies_row"),
    ],
)
def test_a_label_that_is_not_there_is_not_found(monkeypatch, writer, change, call):
    stored(monkeypatch, call, None)

    with pytest.raises(HTTPException) as refused:
        CHANGES[change](make_user())

    assert (refused.value.status_code, refused.value.detail) == (404, service.NOT_FOUND)


@pytest.mark.parametrize(
    ("count", "detail"),
    [
        (1, "This label is used by 1 policy. Remove it from that policy first."),
        (3, "This label is used by 3 policies. Remove it from those policies first."),
    ],
)
def test_deleting_a_label_in_use_without_the_option_is_a_conflict(
    monkeypatch, writer, count, detail
):
    call = stored(monkeypatch, "delete_label_row", {"policy_count": count, "deleted": False})

    with pytest.raises(HTTPException) as refused:
        service.delete_label(make_user(), WORKSPACE, LABEL)

    assert (refused.value.status_code, refused.value.detail) == (409, detail)
    assert call.call_args.kwargs["remove_from_policies"] is False


def test_deleting_with_the_option_passes_it_and_the_person_on(monkeypatch, writer):
    call = stored(monkeypatch, "delete_label_row", {"policy_count": 2, "deleted": True})

    CHANGES["delete"](make_user())

    assert call.call_args.kwargs == {
        "remove_from_policies": True,
        "actor_id": make_user().id,
        "actor_name": make_user().name,
    }


def test_a_merge_answers_with_the_kept_label_and_the_count(monkeypatch, writer):
    call = stored(monkeypatch, "merge_label_row", {"label_row": ROW, "updated_count": 4})

    answer = CHANGES["merge"](make_user())

    assert (answer["label"]["id"], answer["label"]["color"]) == (TARGET, "purple")
    assert answer["updatedCount"] == 4
    assert call.call_args.args[1:] == (WORKSPACE, LABEL, TARGET)


def test_a_label_cannot_be_merged_into_itself(monkeypatch, writer):
    call = stored(monkeypatch, "merge_label_row", None)

    with pytest.raises(HTTPException) as refused:
        service.merge_label(make_user(), WORKSPACE, LABEL.upper(), LABEL)

    assert (refused.value.status_code, refused.value.detail) == (422, service.SAME_LABEL)
    call.assert_not_called()


def test_choosing_policies_reports_what_changed_and_what_was_full(monkeypatch, writer):
    stored(
        monkeypatch,
        "set_label_policies_row",
        {"label_row": ROW, "updated_count": 1, "skipped_policy_ids": [OTHER_POLICY]},
    )

    answer = CHANGES["choose"](make_user())

    assert (answer["label"]["name"], answer["updatedCount"]) == ("Privacy", 1)
    assert answer["skippedPolicyIds"] == [OTHER_POLICY]


def test_a_policy_that_is_not_in_the_workspace_is_not_found(monkeypatch, writer):
    refusal = APIError(
        {"message": service.POLICY_GONE, "code": "P0002", "hint": None, "details": None}
    )
    monkeypatch.setattr(
        service.repository, "set_label_policies_row", MagicMock(side_effect=refusal)
    )

    with pytest.raises(HTTPException) as refused:
        CHANGES["choose"](make_user())

    assert refused.value.status_code == 404
    assert refused.value.detail == (
        "This policy could not be found. Refresh the page and try again."
    )


def test_choosing_policies_takes_at_most_200_together():
    ids = [str(uuid4()) for _ in range(201)]

    LabelPoliciesInput(add=ids[:100], remove=ids[100:200])
    for values in ({"add": ids}, {"add": ids[:101], "remove": ids[101:]}):
        with pytest.raises(ValidationError):
            LabelPoliciesInput(**values)


@pytest.mark.parametrize(
    "values",
    [
        {"add": [POLICY], "remove": [POLICY.upper()]},
        {"add": ["not-an-id"]},
        {"add": [POLICY], "policies": []},
    ],
    ids=["both-ways", "not-an-id", "unknown-field"],
)
def test_choosing_policies_refuses_a_request_that_makes_no_sense(values):
    with pytest.raises(ValidationError):
        LabelPoliciesInput(**values)


def test_a_merge_request_takes_target_id():
    assert str(MergeLabelInput(targetId=TARGET).target_id) == TARGET
    for values in ({}, {"targetId": "nope"}):
        with pytest.raises(ValidationError):
            MergeLabelInput(**values)


@pytest.mark.parametrize(
    ("call", "function", "params"),
    [
        (
            lambda admin: repository.delete_label_row(
                admin, "w", "l", remove_from_policies=True, actor_id="u", actor_name="Ada"
            ),
            "delete_policy_label",
            {"p_remove_from_policies": True},
        ),
        (
            lambda admin: repository.merge_label_row(
                admin, "w", "l", "t", actor_id="u", actor_name="Ada"
            ),
            "merge_policy_labels",
            {"p_target_id": "t"},
        ),
        (
            lambda admin: repository.set_label_policies_row(
                admin, "w", "l", ["a"], ["r"], actor_id="u", actor_name="Ada"
            ),
            "set_policy_label_policies",
            {"p_add": ["a"], "p_remove": ["r"]},
        ),
    ],
    ids=["delete", "merge", "choose"],
)
def test_each_change_is_one_database_call(call, function, params):
    admin = MagicMock()
    admin.rpc.return_value.execute.return_value = SimpleNamespace(data=[])

    assert call(admin) is None
    admin.rpc.assert_called_once_with(
        function,
        {
            "p_workspace_id": "w",
            "p_label_id": "l",
            "p_actor_id": "u",
            "p_actor_name": "Ada",
            **params,
        },
    )
    admin.table.assert_not_called()
