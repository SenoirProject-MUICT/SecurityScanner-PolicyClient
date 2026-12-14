import logging

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import policies as repository
from policydesk_api.repositories import workspaces as workspaces_repository
from policydesk_api.services.workspace_access import require_admin, require_member

logger = logging.getLogger("policydesk.api.workspace")


def get_settings(user: AuthenticatedUser, workspace_id: str) -> dict:
    membership = require_member(user.supabase, workspace_id, user.id)
    return {
        "policyReviewEnabled": repository.get_review_enabled(user.supabase, workspace_id),
        "canManage": membership["role"] == "admin",
        # What turning review off would send back to draft.
        "pendingCount": repository.count_policies_with_status(
            user.supabase, workspace_id, "pending"
        ),
        "rejectedCount": repository.count_policies_with_status(
            user.supabase, workspace_id, "rejected"
        ),
        "bannerUrl": workspaces_repository.get_banner_url(user.supabase, workspace_id),
    }


def update_settings(
    user: AuthenticatedUser, workspace_id: str, policy_review_enabled: bool
) -> dict:
    require_admin(
        user.supabase, workspace_id, user.id, "Only workspace admins can change policy review."
    )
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
