import logging

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import OWNER, require_owner, require_reviewer_or_above
from policydesk_api.core.picture_links import banner_fields
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import policies as repository
from policydesk_api.repositories import workspaces as workspaces_repository

logger = logging.getLogger("policydesk.api.workspace")

OWNER_ONLY = "Only the workspace owner can change policy review."


def get_settings(user: AuthenticatedUser, workspace_id: str) -> dict:
    membership = require_reviewer_or_above(user.supabase, workspace_id, user.id)
    banner = workspaces_repository.get_banner(user.supabase, workspace_id)
    return {
        "policyReviewEnabled": repository.get_review_enabled(user.supabase, workspace_id),
        "canManage": membership["role"] == OWNER,
        # What turning review off would send back to draft.
        "pendingCount": repository.count_policies_with_status(
            user.supabase, workspace_id, "pending"
        ),
        "rejectedCount": repository.count_policies_with_status(
            user.supabase, workspace_id, "rejected"
        ),
        **banner_fields(workspace_id, banner.get("banner_url"), banner.get("banner_placeholder")),
    }


def update_settings(
    user: AuthenticatedUser, workspace_id: str, policy_review_enabled: bool
) -> dict:
    require_owner(user.supabase, workspace_id, user.id, OWNER_ONLY)
    returned = repository.set_review_enabled(
        get_admin_client(), workspace_id, policy_review_enabled, user.id, user.name
    )
    logger.info(
        "Policy review setting saved workspace_id=%s actor_id=%s enabled=%s returned_to_draft=%s",
        workspace_id,
        user.id,
        policy_review_enabled,
        returned,
    )
    return {"policyReviewEnabled": policy_review_enabled, "returnedToDraftCount": returned}
