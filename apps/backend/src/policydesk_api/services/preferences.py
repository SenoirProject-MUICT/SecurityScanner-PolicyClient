"""The signed-in person's own preferences (they follow them across devices)."""

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import profiles as repository
from policydesk_api.services import feature_flags

DEFAULT_CHECKS_LABEL = "pipeline"
DEFAULT_LANGUAGE = "en"


def _response_from_row(row: dict, *, thai_enabled: bool) -> dict:
    saved_language = row.get("language") or DEFAULT_LANGUAGE
    effective_language = saved_language if (thai_enabled or saved_language == "en") else "en"
    return {
        "checksLabel": row.get("checks_label") or DEFAULT_CHECKS_LABEL,
        "language": saved_language,
        "effectiveLanguage": effective_language,
    }


def get_preferences(user: AuthenticatedUser) -> dict:
    row = repository.get_account_settings(get_admin_client(), user.id)
    return _response_from_row(row, thai_enabled=feature_flags.is_thai_enabled())


def update_preferences(
    user: AuthenticatedUser,
    *,
    checks_label: str | None = None,
    language: str | None = None,
) -> dict:
    thai_enabled = feature_flags.is_thai_enabled()
    if language == "th" and not thai_enabled:
        raise HTTPException(403, "Thai language is currently turned off.")

    client = get_admin_client()
    repository.set_preferences(client, user.id, checks_label=checks_label, language=language)
    row = repository.get_account_settings(client, user.id)
    return _response_from_row(row, thai_enabled=thai_enabled)
