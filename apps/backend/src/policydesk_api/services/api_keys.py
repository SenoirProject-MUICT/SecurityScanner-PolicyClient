"""Creating, listing and revoking workspace API keys (owners and security admins only).

The role check uses the caller's own session, like every other workspace action. The table itself
is only reachable with the service role, so these functions run with the admin client after the
check. The plaintext key is returned by `create_key` and nowhere else; it is never logged.
"""

import logging
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core import api_keys as keys
from policydesk_api.core.permissions import require_security_admin_or_owner
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.core.validation import reject_nul_bytes
from policydesk_api.repositories import api_keys as repository

logger = logging.getLogger("policydesk.api.api_keys")

MANAGE_KEYS = "Only a security admin or the owner can manage API keys."
# Must match the trigger in the migration, which is what enforces it.
MAX_ACTIVE_KEYS = 25
# PostgREST turns SQLSTATE PT409 into HTTP 409; the API maps it to its own message.
LIMIT_ERROR_CODE = "PT409"
MAX_NAME_LENGTH = 80


def _public(row: dict) -> dict:
    """The camelCase view of a row. key_hash is deliberately not copied."""
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "name": row["name"],
        "prefix": row["prefix"],
        "scopes": row["scopes"],
        "createdBy": row["created_by"],
        "createdAt": row["created_at"],
        "lastUsedAt": row["last_used_at"],
        "expiresAt": row["expires_at"],
        "revokedAt": row["revoked_at"],
    }


def _clean_name(raw: str) -> str:
    name = raw.strip()
    try:
        reject_nul_bytes(name)
    except ValueError as error:
        raise HTTPException(
            status_code=422, detail="Name contains an unsupported character."
        ) from error
    if not 1 <= len(name) <= MAX_NAME_LENGTH:
        raise HTTPException(
            status_code=422, detail=f"Name must be 1 to {MAX_NAME_LENGTH} characters."
        )
    return name


def _clean_scopes(scopes: list[str] | None) -> list[str]:
    if scopes is None:
        return list(keys.DEFAULT_SCOPES)
    unique = list(dict.fromkeys(scopes))
    if not unique or any(scope not in keys.ALLOWED_SCOPES for scope in unique):
        raise HTTPException(
            status_code=422,
            detail=f"Scopes must be one or more of: {', '.join(keys.ALLOWED_SCOPES)}.",
        )
    if any(keys.is_scanner_scope(scope) for scope in unique) and not all(
        keys.is_scanner_scope(scope) for scope in unique
    ):
        raise HTTPException(
            status_code=422,
            detail="A scanner scope cannot be combined with another scope. "
            "Create a separate key for each.",
        )
    return unique


DEFAULT_LIST_LIMIT = 100
MAX_LIST_LIMIT = 200


def list_keys(
    user: AuthenticatedUser,
    workspace_id: str,
    limit: int = DEFAULT_LIST_LIMIT,
    offset: int = 0,
) -> list[dict]:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, MANAGE_KEYS)
    limit = max(1, min(limit, MAX_LIST_LIMIT))
    rows = repository.list_keys(get_admin_client(), workspace_id, limit, max(0, offset))
    return [_public(row) for row in rows]


def create_key(
    user: AuthenticatedUser,
    workspace_id: str,
    name: str,
    scopes: list[str] | None,
    expires_in_days: int,
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, MANAGE_KEYS)
    clean_name = _clean_name(name)
    clean_scopes = _clean_scopes(scopes)
    if type(expires_in_days) is not int or not 1 <= expires_in_days <= keys.MAX_EXPIRY_DAYS:
        raise HTTPException(
            status_code=422,
            detail=f"Expiry is required and must be 1 to {keys.MAX_EXPIRY_DAYS} days.",
        )
    now = datetime.now(UTC)
    admin = get_admin_client()
    generated = keys.generate_key()
    expires_at = (now + timedelta(days=expires_in_days)).isoformat()
    try:
        row = repository.insert_key(
            admin,
            {
                "workspace_id": workspace_id,
                "name": clean_name,
                "prefix": generated.prefix,
                "key_hash": generated.key_hash,
                "scopes": clean_scopes,
                "created_by": user.id,
                "expires_at": expires_at,
            },
        )
    except APIError as error:
        # The cap is enforced by the `api_keys_limit` trigger, under a per-workspace lock, so two
        # simultaneous creates cannot both take the last slot.
        if error.code == LIMIT_ERROR_CODE:
            raise HTTPException(
                status_code=409,
                detail=f"A workspace can hold {MAX_ACTIVE_KEYS} active API keys. Revoke one first.",
            ) from error
        raise
    logger.info(
        "API key created workspace_id=%s key_id=%s actor_id=%s scopes=%s",
        workspace_id,
        row["id"],
        user.id,
        ",".join(clean_scopes),
    )
    # The only place the plaintext key is ever returned.
    return {**_public(row), "key": generated.plaintext}


def revoke_key(user: AuthenticatedUser, workspace_id: str, key_id: str) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, MANAGE_KEYS)
    admin = get_admin_client()
    if repository.get_in_workspace(admin, workspace_id, key_id) is None:
        raise HTTPException(status_code=404, detail="API key not found.")
    row = repository.revoke(admin, workspace_id, key_id, datetime.now(UTC).isoformat())
    if row is None:
        raise HTTPException(status_code=404, detail="API key not found.")
    logger.info(
        "API key revoked workspace_id=%s key_id=%s actor_id=%s", workspace_id, key_id, user.id
    )
    return _public(row)
