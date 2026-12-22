"""The platform's list of scanner versions. Only the Platform owner changes it, through one audited call."""

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.supabase import get_admin_client

IN_USE = (
    "Repositories or setup pull requests still use this version. Publish a newer version "
    "and make it the default instead."
)


def change(
    user: AuthenticatedUser,
    action: str,
    version: str,
    *,
    sha: str | None = None,
    notes: str | None = None,
    make_default: bool = False,
) -> dict:
    try:
        result = (
            get_admin_client()
            .rpc(
                "change_scanner_version",
                {
                    "p_actor": user.id,
                    "p_action": action,
                    "p_version": version,
                    "p_sha": sha,
                    "p_notes": notes,
                    "p_make_default": make_default,
                },
            )
            .execute()
            .data
        )
    except APIError as error:
        if error.code == "23505":
            raise HTTPException(409, "This version name or commit is already published.") from error
        if error.code == "23503":
            raise HTTPException(409, IN_USE) from error
        if error.code == "P0001":
            raise HTTPException(
                409,
                "The default version cannot be removed. Make another version the default first.",
            ) from error
        raise
    if result is None:
        raise HTTPException(403, "Only the Platform owner can do this.")
    if not isinstance(result, dict):
        raise HTTPException(502, "The database returned an unexpected answer.")
    if result.get("missing"):
        raise HTTPException(404, "No such scanner version.")
    return result
