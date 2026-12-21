import logging

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import require_owner, require_security_admin_or_owner
from policydesk_api.repositories import training as repository

logger = logging.getLogger("policydesk.api.training")

_READ_PERMISSION = "Only security admins and owners can access training data."
_OWNER_PERMISSION = "Only the workspace owner can change training data retention."
_RPC_ERROR_STATUS = {"PT403": 403, "PT404": 404, "PT422": 422}


def _call(operation, *args) -> dict:
    try:
        return operation(*args)
    except APIError as error:
        status = _RPC_ERROR_STATUS.get(error.code or "")
        if status is None:
            raise
        raise HTTPException(status_code=status, detail=error.message) from error


def get_settings(user: AuthenticatedUser, workspace_id: str) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _READ_PERMISSION)
    return repository.get_settings(user.supabase, workspace_id)


def set_retention(user: AuthenticatedUser, workspace_id: str, retention_days: int | None) -> dict:
    require_owner(user.supabase, workspace_id, user.id, _OWNER_PERMISSION)
    saved = _call(repository.set_retention, user.supabase, workspace_id, retention_days)
    logger.info(
        "Training retention saved workspace_id=%s actor_id=%s retention_days=%s",
        workspace_id,
        user.id,
        retention_days,
    )
    return saved


def set_excluded(
    user: AuthenticatedUser, workspace_id: str, sample_id: str, excluded: bool
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, _READ_PERMISSION)
    return _call(repository.set_excluded, user.supabase, workspace_id, sample_id, excluded)
