"""The signed-in person's own preferences (they follow them across devices)."""

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import profiles as repository

DEFAULT_CHECKS_LABEL = "pipeline"


def get_preferences(user: AuthenticatedUser) -> dict:
    row = repository.get_account_settings(get_admin_client(), user.id)
    return {"checksLabel": row.get("checks_label") or DEFAULT_CHECKS_LABEL}


def set_checks_label(user: AuthenticatedUser, label: str) -> dict:
    repository.set_checks_label(get_admin_client(), user.id, label)
    return {"checksLabel": label}
