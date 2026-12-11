import pytest
from pydantic import ValidationError

from policydesk_api.core.config import Settings, get_settings
from policydesk_api.schemas.policy import (
    ActivityInput,
    ApprovalDecisionInput,
    PolicyInput,
    PolicyStatusInput,
    PolicyUpdateInput,
    ReviewDecisionInput,
)
from policydesk_api.schemas.repository import LinkedRepositoriesInput, LinkInstallationInput
from policydesk_api.schemas.workspace import WorkspaceAction, WorkspaceSettingsInput


def test_a_policy_defaults_to_a_draft():
    policy = PolicyInput(name="MFA")

    assert (policy.status, policy.description, policy.labels, policy.effective_from) == (
        "draft",
        "",
        [],
        None,
    )


def test_the_api_speaks_camel_case():
    policy = PolicyInput.model_validate(
        {"name": "MFA", "effectiveFrom": "2026-01-01", "effectiveUntil": "2026-02-01"}
    )
    action = WorkspaceAction.model_validate(
        {"action": "a", "workspaceId": "w", "expiresInDays": 7, "unknown": 1}
    )

    assert (policy.effective_from, policy.effective_until) == ("2026-01-01", "2026-02-01")
    assert (action.workspace_id, action.expires_in_days) == ("w", 7)
    assert (
        LinkInstallationInput.model_validate({"token": "t", "installationId": 5}).installation_id
        == 5
    )
    assert LinkedRepositoriesInput.model_validate({"repositoryIds": ["a"]}).repository_ids == ["a"]
    assert WorkspaceSettingsInput.model_validate(
        {"policyReviewEnabled": True}
    ).policy_review_enabled
    assert (
        ActivityInput.model_validate(
            {"policyId": "p", "policyName": "n", "activityType": "added"}
        ).policy_id
        == "p"
    )
    assert (
        PolicyUpdateInput.model_validate({"name": "MFA", "expectedVersion": 3}).expected_version
        == 3
    )
    assert (
        ReviewDecisionInput.model_validate({"note": "ok", "expectedVersion": 2}).expected_version
        == 2
    )


@pytest.mark.parametrize(
    "values",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "ab"},
        {"name": "  ab  "},
        {"name": "MFA\x00rule"},
        {"name": "x" * 161},
        {"name": "MFA", "description": "x" * 10001},
        {"name": "MFA", "description": "bad\x00desc"},
        # Clients cannot ask for the workflow-owned states.
        {"name": "MFA", "status": "inactive"},
        {"name": "MFA", "status": "rejected"},
        # Label count, length, empty, duplicate, and NUL limits.
        {"name": "MFA", "labels": [""]},
        {"name": "MFA", "labels": ["   "]},
        {"name": "MFA", "labels": ["x" * 33]},
        {"name": "MFA", "labels": ["alpha", "alpha"]},
        {"name": "MFA", "labels": ["alpha", "ALPHA"]},
        {"name": "MFA", "labels": ["bad\x00tag"]},
        {"name": "MFA", "labels": [f"label-{i}" for i in range(51)]},
        # Strict ISO YYYY-MM-DD dates within 1900-2100 and ordered range.
        {"name": "MFA", "effectiveFrom": ""},
        {"name": "MFA", "effectiveFrom": "tomorrow"},
        {"name": "MFA", "effectiveFrom": "infinity"},
        {"name": "MFA", "effectiveFrom": "today"},
        {"name": "MFA", "effectiveFrom": "01/02/2026"},
        {"name": "MFA", "effectiveFrom": "2026-02-30"},
        {"name": "MFA", "effectiveFrom": "0000-01-01"},
        {"name": "MFA", "effectiveFrom": "1899-12-31"},
        {"name": "MFA", "effectiveFrom": "2101-01-01"},
        {"name": "MFA", "effectiveFrom": "5874897-12-31"},
        {"name": "MFA", "effectiveUntil": "infinity"},
        {"name": "MFA", "effectiveFrom": "2026-05-02", "effectiveUntil": "2026-05-01"},
    ],
)
def test_policy_input_limits(values):
    with pytest.raises(ValidationError):
        PolicyInput(**values)


def test_policy_input_trims_name_and_labels():
    policy = PolicyInput(
        name="  Require MFA  ",
        labels=[" Security ", "Privacy"],
        effectiveFrom="2026-01-01",
        effectiveUntil="2026-01-01",
    )

    assert policy.name == "Require MFA"
    assert policy.labels == ["Security", "Privacy"]


@pytest.mark.parametrize("status", ["draft", "pending", "rejected"])
def test_the_status_switch_only_takes_on_or_off(status):
    with pytest.raises(ValidationError):
        PolicyStatusInput(status=status)


@pytest.mark.parametrize(
    ("schema", "values"),
    [
        (ApprovalDecisionInput, {"note": "x" * 1001}),
        (ApprovalDecisionInput, {"expected_version": 0}),
        (PolicyUpdateInput, {"name": "n"}),
        (PolicyUpdateInput, {"name": "n", "expected_version": 0}),
        (ReviewDecisionInput, {"note": "ok"}),
        (ReviewDecisionInput, {"note": "ok", "expected_version": 0}),
        (LinkInstallationInput, {"token": "", "installation_id": 1}),
        (LinkInstallationInput, {"token": "x" * 4001, "installation_id": 1}),
        (LinkedRepositoriesInput, {"repository_ids": ["x"] * 1001}),
        (ActivityInput, {"policy_id": "p", "policy_name": "n", "activity_type": "edited"}),
        (WorkspaceSettingsInput, {}),
    ],
)
def test_other_input_limits(schema, values):
    with pytest.raises(ValidationError):
        schema(**values)


def test_a_private_key_pasted_on_one_line_is_unescaped():
    assert (
        Settings(
            github_app_private_key="-----BEGIN-----\\nabc\\n-----END-----\\n"
        ).github_app_private_key
        == "-----BEGIN-----\nabc\n-----END-----"
    )


def test_settings_come_from_prefixed_variables(settings_env):
    settings_env(
        supabase_url="http://db.test",
        cors_origins='["https://a.test","https://b.test"]',
        unknown="ignored",
    )

    assert get_settings().supabase_url == "http://db.test"
    assert get_settings().cors_origins == ["https://a.test", "https://b.test"]


def test_safe_defaults():
    settings = Settings()

    assert (
        settings.supabase_url,
        settings.supabase_service_role_key,
        settings.github_webhook_secret,
    ) == ("", "", "")
    assert settings.cors_origins == ["http://localhost:5173"]
