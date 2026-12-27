import base64
import hashlib
import logging
import re
import secrets
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import ASSIGNABLE_ROLES, OWNER, REVIEWER, SECURITY_ADMIN
from policydesk_api.core.picture_links import banner_fields
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import audit_log
from policydesk_api.schemas.workspace import WorkspaceAction
from policydesk_api.services import notifications, policy_reading, workspace_images
from policydesk_api.services.avatars import add_avatar_urls, avatar_urls_by_user

logger = logging.getLogger("policydesk.api.workspace")


class AlreadyMemberError(HTTPException):
    """409 for someone who is already in a workspace; the body also names it so the app can open it."""

    def __init__(self, workspace_id: str) -> None:
        super().__init__(status_code=409, detail="You already belong to this workspace.")
        self.workspace_id = workspace_id


class CodedError(HTTPException):
    """A refusal whose body also carries a stable code for the app."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


# The one owner per workspace cannot be removed or demoted; ownership moves
# only through the transfer-ownership action. The database trigger raises the
# same message, so API and REST writes agree.
OWNER_REQUIRED = "The workspace owner cannot be removed or demoted. Transfer ownership first."
MANAGE_MEMBERS = "Only the workspace owner can manage members."
ONE_DEFAULT_INDEX = "workspace_memberships_one_default_per_user_idx"
INVITE_PENDING_MANAGE = (
    "This member still has a pending invitation. They get access when they accept it; "
    "cancel the invitation instead."
)
NOT_TRANSFERABLE = "Ownership can only be transferred to an active security admin."
ALREADY_OWNER = "You already own this workspace."
OWNER_CANNOT_LEAVE = (
    "The workspace owner cannot leave. Transfer ownership to a security admin first."
)


def execute_workspace_member_action(
    payload: WorkspaceAction, user: AuthenticatedUser
) -> dict[str, Any]:
    admin = get_admin_client()
    if payload.action == "list-workspaces":
        return {"workspaces": _resolve_user_workspaces(admin, user)}
    if payload.action == "create-workspace":
        return _create_workspace(admin, user, payload.name)
    if payload.action == "join-workspace":
        return _join_workspace(admin, user, payload.code)
    if payload.action == "list-invites":
        return {"invites": _list_invites(admin, user)}
    if payload.action == "accept-invite":
        return _accept_invite(admin, user, payload.invite_id)
    if payload.action == "decline-invite":
        return _decline_invite(admin, user, payload.invite_id)

    workspace_id = _uuid(payload.workspace_id, "Choose a valid workspace.")
    memberships = _maybe_data(
        admin.table("workspace_memberships")
        .select("id,role,status,is_default")
        .eq("workspace_id", workspace_id)
        .eq("user_id", user.id)
        .maybe_single()
        .execute()
    )
    if not memberships or memberships["status"] != "active":
        raise HTTPException(
            status_code=403, detail="You are not an active member of this workspace."
        )
    is_owner = memberships["role"] == OWNER

    if payload.action == "leave-workspace":
        return _leave_workspace(admin, workspace_id, user, memberships)

    if payload.action == "list-members":
        rows = (
            admin.table("workspace_memberships")
            .select("id,workspace_id,user_id,email,display_name,role,status,is_default,created_at")
            .eq("workspace_id", workspace_id)
            .order("created_at")
            .execute()
            .data
            or []
        )
        add_avatar_urls(admin, rows, id_key="user_id", out_key="avatar_url")
        return {"members": rows, "canManage": is_owner}
    if not is_owner:
        raise HTTPException(status_code=403, detail=MANAGE_MEMBERS)

    if payload.action == "update-workspace":
        name = (payload.name or "").strip()
        if not name or len(name) > 100:
            raise HTTPException(
                status_code=422, detail="Enter a workspace name up to 100 characters."
            )
        result = _maybe_data(
            admin.table("workspaces")
            .update({"name": name, "updated_at": datetime.now(UTC).isoformat()})
            .eq("id", workspace_id)
            .select("id,name,banner_url,banner_placeholder")
            .maybe_single()
            .execute()
        )
        if not result:
            raise HTTPException(status_code=404, detail="This workspace could not be found.")
        return {
            "workspace": {
                "workspaceId": result["id"],
                "name": result["name"],
                **banner_fields(
                    result["id"], result.get("banner_url"), result.get("banner_placeholder")
                ),
            }
        }

    if payload.action == "delete-workspace":
        result = _maybe_data(
            admin.table("workspaces")
            .delete()
            .eq("id", workspace_id)
            .select("id")
            .maybe_single()
            .execute()
        )
        if not result:
            raise HTTPException(status_code=404, detail="This workspace could not be found.")
        logger.info("Workspace deleted workspace_id=%s actor_id=%s", workspace_id, user.id)
        # Only now that the workspace is gone, and by the ID the database answered with.
        workspace_images.remove_all_files(admin, result["id"])
        return {"success": True}

    if payload.action == "list-join-codes":
        rows = (
            admin.table("workspace_join_codes")
            .select("id,workspace_id,expires_at,created_at,revoked_at,code_ciphertext")
            .eq("workspace_id", workspace_id)
            .order("created_at", desc=True)
            .execute()
            .data
            or []
        )
        return {
            "joinCodes": [
                {
                    key: row[key]
                    for key in ("id", "workspace_id", "expires_at", "created_at", "revoked_at")
                }
                | {"code_available": bool(row.get("code_ciphertext"))}
                for row in rows
            ]
        }
    if payload.action == "reveal-join-code":
        code_id = _uuid(payload.code_id, "Choose a valid join code.")
        row = _maybe_data(
            admin.table("workspace_join_codes")
            .select("code_ciphertext")
            .eq("id", code_id)
            .eq("workspace_id", workspace_id)
            .maybe_single()
            .execute()
        )
        if not row or not row.get("code_ciphertext"):
            raise HTTPException(
                status_code=404,
                detail="This code cannot be revealed. Codes created before code recovery was enabled are not recoverable.",
            )
        try:
            code = _join_code_cipher().decrypt(row["code_ciphertext"].encode()).decode()
        except (InvalidToken, ValueError) as error:
            raise HTTPException(
                status_code=500,
                detail="This join code could not be decrypted. Check the backend encryption configuration.",
            ) from error
        # Before the code is returned: no entry, no code.
        audit_log.record_join_code_reveal(admin, workspace_id, code_id.lower())
        return {"code": code}
    if payload.action == "create-join-code":
        if payload.expires_in_days not in (1, 7, 30):
            raise HTTPException(status_code=422, detail="Choose an expiration of 1, 7, or 30 days.")
        code = "PD-" + "-".join(secrets.token_hex(2).upper() for _ in range(6))
        expires_at = (datetime.now(UTC) + timedelta(days=payload.expires_in_days)).isoformat()
        ciphertext = _join_code_cipher().encrypt(code.encode()).decode()
        row = (
            admin.table("workspace_join_codes")
            .insert(
                {
                    "workspace_id": workspace_id,
                    "code_hash": _hash_code(code),
                    "code_ciphertext": ciphertext,
                    "created_by": user.id,
                    "expires_at": expires_at,
                }
            )
            .select("id,workspace_id,expires_at,created_at")
            .single()
            .execute()
            .data
        )
        return {"joinCode": {**row, "code": code}}
    if payload.action == "revoke-join-code":
        code_id = _uuid(payload.code_id, "Choose a valid join code.")
        result = _maybe_data(
            admin.table("workspace_join_codes")
            .update({"revoked_at": datetime.now(UTC).isoformat()})
            .eq("id", code_id)
            .eq("workspace_id", workspace_id)
            .is_("revoked_at", "null")
            .select("id")
            .maybe_single()
            .execute()
        )
        if not result:
            raise HTTPException(status_code=404, detail="This join code is no longer active.")
        return {"success": True}
    if payload.action == "invite":
        return {"member": _invite(admin, workspace_id, user, payload.email)}

    member_id = _uuid(payload.member_id, "Choose a valid workspace member.")
    target = _maybe_data(
        admin.table("workspace_memberships")
        .select("id,role,status,user_id,email,display_name")
        .eq("id", member_id)
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )
    if not target:
        raise HTTPException(status_code=404, detail="That member is no longer in this workspace.")
    if payload.action == "transfer-ownership":
        return _transfer_ownership(admin, workspace_id, user, member_id, target)
    if payload.action == "set-role":
        if target["status"] == "invited":
            raise HTTPException(status_code=409, detail=INVITE_PENDING_MANAGE)
        if payload.role not in ASSIGNABLE_ROLES:
            raise HTTPException(status_code=422, detail="Choose either security admin or reviewer.")
        _refuse_owner_role_change(target)
        if target["role"] == payload.role:
            return {"success": True}
        updated = _execute_membership_write(
            lambda: (
                admin.table("workspace_memberships")
                .update({"role": payload.role, "updated_at": datetime.now(UTC).isoformat()})
                .eq("id", member_id)
                .eq("workspace_id", workspace_id)
                .neq("role", payload.role)
                .select("id")
                .execute()
                .data
            )
        )
        if updated:
            label = "Security admin" if payload.role == SECURITY_ADMIN else "Reviewer"
            _notify_role_change(workspace_id, user, target, label)
        return {"success": True}
    if payload.action == "set-status":
        if target["status"] == "invited":
            raise HTTPException(status_code=409, detail=INVITE_PENDING_MANAGE)
        if payload.status not in ("active", "disabled"):
            raise HTTPException(status_code=422, detail="Choose active or disabled.")
        if target["role"] == OWNER and target["status"] == "active" and payload.status != "active":
            raise HTTPException(status_code=409, detail=OWNER_REQUIRED)
        updates: dict[str, Any] = {
            "status": payload.status,
            "updated_at": datetime.now(UTC).isoformat(),
        }
        if payload.status == "disabled":
            updates["is_default"] = False
        elif payload.status == "active":
            if target.get("email"):
                auth_user = _find_auth_user(target["email"].strip().lower())
                if auth_user:
                    updates["user_id"] = auth_user["id"]
                    updates["email"] = auth_user.get("email", target["email"]).strip().lower()
                    updates["display_name"] = _display_name(auth_user)
            target_user_id = updates.get("user_id") or target.get("user_id")
            updates["is_default"] = not _user_has_other_active_default(
                admin, target_user_id, member_id
            )
        result = _update_membership_status(admin, workspace_id, member_id, updates)
        if not result:
            raise HTTPException(
                status_code=404, detail="That member is no longer in this workspace."
            )
        if result["status"] != payload.status:
            raise HTTPException(
                status_code=500, detail="The member status could not be updated. Try again."
            )
        logger.info(
            "Workspace member status updated membership_id=%s workspace_id=%s user_id=%s status=%s",
            member_id,
            workspace_id,
            result.get("user_id"),
            result["status"],
        )
        if payload.status == "active" and target["status"] != "active" and result.get("user_id"):
            policy_reading.request_reads_for_member(workspace_id, result["user_id"])
        return {"success": True}
    if payload.action == "remove":
        if target["role"] == OWNER and target["status"] == "active":
            raise HTTPException(status_code=409, detail=OWNER_REQUIRED)
        _execute_membership_write(
            lambda: (
                admin.table("workspace_memberships")
                .delete()
                .eq("id", member_id)
                .eq("workspace_id", workspace_id)
                .execute()
            )
        )
        if target.get("user_id"):
            # Always purge (a disabled member keeps their rows too); only an active member is told.
            notifications.member_removed(
                workspace_id, target["user_id"], tell_them=target["status"] == "active"
            )
        return {"success": True}
    raise HTTPException(status_code=400, detail="Unknown workspace member action.")


def _leave_workspace(admin: Any, workspace_id: str, user: AuthenticatedUser, own: dict) -> dict:
    """Remove only the caller's own membership.

    The one owner cannot leave: ownership moves only through transfer-ownership, so a
    workspace is never left without an owner. Security admins and reviewers can always
    leave. Nothing else changes, and the caller's other workspaces are untouched.
    """
    if own["role"] == OWNER:
        raise HTTPException(status_code=409, detail=OWNER_CANNOT_LEAVE)
    was_default = bool(own.get("is_default"))
    _execute_membership_write(
        lambda: (
            admin.table("workspace_memberships")
            .delete()
            .eq("id", own["id"])
            .eq("workspace_id", workspace_id)
            .eq("user_id", user.id)
            .execute()
        )
    )
    if was_default:
        _promote_next_default(admin, user.id)
    notifications.member_removed(workspace_id, user.id, tell_them=False)
    notifications.notify_workspace(
        workspace_id, "workspace.member_left", actor_id=user.id, data={"name": user.name}
    )
    logger.info("Workspace left workspace_id=%s user_id=%s", workspace_id, user.id)
    return {"success": True}


def _promote_next_default(admin: Any, user_id: str) -> None:
    """After the default workspace is left, make the oldest remaining one the default."""
    rows = (
        admin.table("workspace_memberships")
        .select("id")
        .eq("user_id", user_id)
        .eq("status", "active")
        .order("created_at")
        .limit(1)
        .execute()
        .data
        or []
    )
    if rows:
        admin.table("workspace_memberships").update(
            {"is_default": True, "updated_at": datetime.now(UTC).isoformat()}
        ).eq("id", rows[0]["id"]).execute()


def _refuse_owner_role_change(target: dict) -> None:
    """A second owner can only ever appear through ownership transfer."""
    if target["role"] == OWNER:
        raise HTTPException(status_code=409, detail=OWNER_REQUIRED)


def _transfer_ownership(
    admin: Any, workspace_id: str, user: AuthenticatedUser, member_id: str, target: dict
) -> dict:
    """Hand the workspace to one of its active security admins, atomically.

    The database function re-verifies the actor and the target and flips both
    membership rows in a single transaction, so the workspace always has
    exactly one active owner: the new owner is promoted and the old one becomes
    a security admin, or neither change happens.
    """
    if target["role"] != SECURITY_ADMIN or target["status"] != "active":
        raise HTTPException(status_code=409, detail=NOT_TRANSFERABLE)
    own = _maybe_data(
        admin.table("workspace_memberships")
        .select("id")
        .eq("workspace_id", workspace_id)
        .eq("user_id", user.id)
        .maybe_single()
        .execute()
    )
    if own and member_id == own.get("id"):
        raise HTTPException(status_code=409, detail=ALREADY_OWNER)
    try:
        admin.rpc(
            "transfer_workspace_ownership",
            {
                "p_workspace_id": workspace_id,
                "p_actor_id": user.id,
                "p_target_member_id": member_id,
            },
        ).execute()
    except APIError as error:
        message = error.message or ""
        if NOT_TRANSFERABLE in message:
            raise HTTPException(status_code=409, detail=NOT_TRANSFERABLE) from error
        if ALREADY_OWNER in message:
            raise HTTPException(status_code=409, detail=ALREADY_OWNER) from error
        if "Only the workspace owner can transfer ownership." in message:
            raise HTTPException(
                status_code=403, detail="Only the workspace owner can transfer ownership."
            ) from error
        raise
    _notify_role_change(workspace_id, user, target, "Owner")
    logger.info(
        "Workspace ownership transferred workspace_id=%s actor_id=%s target_member_id=%s",
        workspace_id,
        user.id,
        member_id,
    )
    return {"success": True}


def _notify_role_change(
    workspace_id: str, user: AuthenticatedUser, target: dict, role: str
) -> None:
    target_id = target.get("user_id")
    if target_id:
        notifications.notify(
            target_id,
            "workspace.your_role_changed",
            {"role": role},
            workspace_id=workspace_id,
            actor_id=user.id,
        )
    notifications.notify_workspace(
        workspace_id,
        "workspace.member_role_changed",
        actor_id=user.id,
        data={"actor": user.name, "name": target["display_name"] or "a member", "role": role},
        exclude_user_ids={target_id} if target_id else None,
    )


def _create_workspace(admin: Any, user: AuthenticatedUser, name: str | None) -> dict:
    cleaned = (name or "").strip()
    if not cleaned or len(cleaned) > 100:
        raise HTTPException(status_code=422, detail="Enter a workspace name up to 100 characters.")
    # One database transaction checks the registration settings and writes the workspace with its
    # owner, so a refused or failed creation leaves nothing behind.
    try:
        created = admin.rpc(
            "create_workspace",
            {
                "p_user_id": user.id,
                "p_email": user.email,
                "p_display_name": user.name,
                "p_name": cleaned,
            },
        ).execute()
    except APIError as error:
        if error.code == "23505":
            raise CodedError(
                409,
                "workspace_create_conflict",
                "Another workspace was just created for your account. Refresh and try again.",
            ) from error
        raise _creation_unavailable(error.code) from error
    except (httpx.HTTPError, RuntimeError) as error:
        raise _creation_unavailable(type(error).__name__) from error
    workspace = created.data
    if workspace["result"] == "closed":
        raise CodedError(
            403,
            "workspace_creation_closed",
            "Only the Platform owner can create workspaces here.",
        )
    return {
        "workspace": {
            "workspaceId": workspace["workspaceId"],
            "name": workspace["name"],
            "role": OWNER,
            "isDefault": workspace["isDefault"],
        }
    }


def _creation_unavailable(reason: str | None) -> CodedError:
    # Only the reason: a database error can quote the refused row, with the person's address.
    logger.warning("Could not create a workspace: %s", reason)
    return CodedError(
        503, "temporarily_unavailable", "Zentra cannot create a workspace right now. Try again."
    )


def _join_workspace(admin: Any, user: AuthenticatedUser, code: str | None) -> dict:
    code_hash = _hash_code(code or "")
    if not code_hash:
        raise HTTPException(status_code=422, detail="Enter a valid workspace join code.")
    join_code = _maybe_data(
        admin.table("workspace_join_codes")
        .select("id,workspace_id,expires_at,revoked_at")
        .eq("code_hash", code_hash)
        .maybe_single()
        .execute()
    )
    if (
        not join_code
        or join_code["revoked_at"]
        or datetime.fromisoformat(join_code["expires_at"].replace("Z", "+00:00"))
        <= datetime.now(UTC)
    ):
        raise HTTPException(status_code=404, detail="This join code is invalid or has expired.")
    existing = _maybe_data(
        admin.table("workspace_memberships")
        .select("id,status")
        .eq("workspace_id", join_code["workspace_id"])
        .eq("user_id", user.id)
        .maybe_single()
        .execute()
    )
    if existing and existing["status"] == "active":
        raise AlreadyMemberError(join_code["workspace_id"])
    if existing and existing["status"] == "disabled":
        raise HTTPException(
            status_code=403, detail="Your access to this workspace is disabled. Contact the owner."
        )
    active = (
        admin.table("workspace_memberships")
        .select("id,is_default")
        .eq("user_id", user.id)
        .eq("status", "active")
        .execute()
        .data
        or []
    )
    is_default = not any(row["is_default"] for row in active)
    email = user.email.strip().lower()
    invited = (
        _maybe_data(
            admin.table("workspace_memberships")
            .select("id")
            .eq("workspace_id", join_code["workspace_id"])
            .eq("email", email)
            .eq("status", "invited")
            .maybe_single()
            .execute()
        )
        if email
        else None
    )
    try:
        _write_join_membership(admin, join_code["workspace_id"], user, email, invited, is_default)
    except APIError as error:
        if error.code != "23505":
            raise
        current = _maybe_data(
            admin.table("workspace_memberships")
            .select("id,status")
            .eq("workspace_id", join_code["workspace_id"])
            .eq("user_id", user.id)
            .maybe_single()
            .execute()
        )
        if current and current["status"] == "disabled":
            raise HTTPException(
                status_code=403,
                detail="Your access to this workspace is disabled. Contact the owner.",
            ) from error
        if current and current["status"] == "active":
            raise AlreadyMemberError(join_code["workspace_id"]) from error
        if is_default:
            try:
                _write_join_membership(
                    admin, join_code["workspace_id"], user, email, invited, False
                )
            except APIError as retry_error:
                if retry_error.code == "23505":
                    raise AlreadyMemberError(join_code["workspace_id"]) from retry_error
                raise
        else:
            raise AlreadyMemberError(join_code["workspace_id"]) from error
    notifications.notify_workspace(
        join_code["workspace_id"],
        "workspace.member_joined",
        actor_id=user.id,
        data={"name": user.name},
    )
    policy_reading.request_reads_for_member(join_code["workspace_id"], user.id)
    return {"success": True, "workspaceId": join_code["workspace_id"]}


def _write_join_membership(
    admin: Any,
    workspace_id: str,
    user: AuthenticatedUser,
    email: str,
    invited: dict | None,
    is_default: bool,
) -> None:
    values = {
        "user_id": user.id,
        "email": email,
        "display_name": user.name,
        "role": REVIEWER,
        "status": "active",
        "is_default": is_default,
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if invited:
        updated = (
            admin.table("workspace_memberships")
            .update(values)
            .eq("id", invited["id"])
            .eq("status", "invited")
            .execute()
            .data
        )
        if not updated:
            raise AlreadyMemberError(workspace_id)
    else:
        admin.table("workspace_memberships").insert(
            {**values, "workspace_id": workspace_id}
        ).execute()


def _resolve_user_workspaces(admin: Any, user: AuthenticatedUser) -> list[dict]:
    email = user.email.strip().lower()
    active = (
        admin.table("workspace_memberships")
        .select("id,is_default")
        .eq("user_id", user.id)
        .eq("status", "active")
        .execute()
        .data
        or []
    )
    logger.info(
        "Workspace membership lookup user_id=%s email_present=%s active_by_user_id=%s",
        user.id,
        bool(email),
        len(active),
    )
    if not active and email:
        # Auth accounts can be recreated for an existing email. Reattach active
        # memberships only; a disabled row never grants access through email.
        email_active = (
            admin.table("workspace_memberships")
            .select("id,workspace_id,user_id,is_default")
            .eq("email", email)
            .eq("status", "active")
            .execute()
            .data
            or []
        )
        logger.info(
            "Workspace active email matches user_id=%s count=%s", user.id, len(email_active)
        )
        default_exists = bool(
            admin.table("workspace_memberships")
            .select("id")
            .eq("user_id", user.id)
            .eq("status", "active")
            .eq("is_default", True)
            .limit(1)
            .execute()
            .data
        )
        for membership in email_active:
            conflicting = _maybe_data(
                admin.table("workspace_memberships")
                .select("id")
                .eq("workspace_id", membership["workspace_id"])
                .eq("user_id", user.id)
                .maybe_single()
                .execute()
            )
            if conflicting and conflicting["id"] != membership["id"]:
                logger.warning(
                    "Could not reattach active workspace membership because another membership uses this user id user_id=%s workspace_id=%s",
                    user.id,
                    membership["workspace_id"],
                )
                continue
            if membership.get("user_id") != user.id:
                keep_default = bool(membership.get("is_default")) and not default_exists
                admin.table("workspace_memberships").update(
                    {
                        "user_id": user.id,
                        "display_name": user.name,
                        "is_default": keep_default,
                        "updated_at": datetime.now(UTC).isoformat(),
                    }
                ).eq("id", membership["id"]).execute()
                default_exists = default_exists or keep_default
                logger.info(
                    "Reattached active workspace membership by email membership_id=%s",
                    membership["id"],
                )
        active = (
            admin.table("workspace_memberships")
            .select("id,is_default")
            .eq("user_id", user.id)
            .eq("status", "active")
            .execute()
            .data
            or []
        )
    rows = (
        admin.table("workspace_memberships")
        .select("workspace_id,role,is_default,status")
        .eq("user_id", user.id)
        .eq("status", "active")
        .order("is_default", desc=True)
        .execute()
        .data
        or []
    )
    if not rows:
        prior = (
            admin.table("workspace_memberships")
            .select("status")
            .eq("user_id", user.id)
            .execute()
            .data
            or []
        )
        if prior:
            logger.warning(
                "No active workspaces available to user user_id=%s membership_statuses=%s",
                user.id,
                [row["status"] for row in prior],
            )
            # Listing available workspaces is account-level access. A disabled
            # membership blocks entry to that workspace, but should not block
            # the user from creating or joining a different workspace.
            return []
        return []
    if not any(row["is_default"] for row in rows):
        first = rows[0]
        admin.table("workspace_memberships").update(
            {"is_default": True, "updated_at": datetime.now(UTC).isoformat()}
        ).eq("workspace_id", first["workspace_id"]).eq("user_id", user.id).execute()
        first["is_default"] = True
    names = (
        admin.table("workspaces")
        .select("id,name,banner_url,banner_placeholder")
        .in_("id", [row["workspace_id"] for row in rows])
        .execute()
        .data
        or []
    )
    by_id = {row["id"]: row for row in names}
    stats = _workspace_stats(admin, [row["workspace_id"] for row in rows])
    return [
        {
            "workspaceId": row["workspace_id"],
            "name": (by_id.get(row["workspace_id"]) or {}).get("name", "Workspace"),
            **_banner_of(row["workspace_id"], by_id),
            "role": row["role"],
            "isDefault": row["is_default"],
            "canLeave": row["role"] != OWNER,
            **stats[row["workspace_id"]],
        }
        for row in rows
    ]


def _banner_of(workspace_id: str, rows: dict[str, dict]) -> dict:
    row = rows.get(workspace_id) or {}
    return banner_fields(workspace_id, row.get("banner_url"), row.get("banner_placeholder"))


def _invite_banner(workspace_id: str, rows: dict[str, dict]) -> dict:
    """The same three fields under the names an invite uses for its workspace."""
    banner = _banner_of(workspace_id, rows)
    return {
        "workspaceBannerUrl": banner["bannerUrl"],
        "workspaceBannerIconUrl": banner["bannerIconUrl"],
        "workspaceBannerPlaceholder": banner["bannerPlaceholder"],
    }


def _workspace_stats(admin: Any, workspace_ids: list[str]) -> dict[str, dict[str, Any]]:
    """Member count, policy count and last activity for each listed workspace.

    Members come from one query for all workspaces. Policies and activity are read per
    workspace as a head count plus a newest-row lookup, so cost follows the number of
    workspaces the caller is in (a handful), never the number of policies. Every query is
    independent, so they run side by side: this list is fetched on each page load, and
    waiting on them one after another would slow every start of the app.
    Last activity is the newest of a policy change, a policy activity entry and a member
    joining.
    """

    def members_query() -> list[dict]:
        return (
            admin.table("workspace_memberships")
            .select("workspace_id,created_at")
            .in_("workspace_id", workspace_ids)
            .eq("status", "active")
            .execute()
            .data
            or []
        )

    def policies_query(wid: str) -> Any:
        return (
            admin.table("policies")
            .select("updated_at", count="exact")
            .eq("workspace_id", wid)
            .order("updated_at", desc=True)
            .limit(1)
            .execute()
        )

    def activity_query(wid: str) -> list[dict]:
        return (
            admin.table("policy_activity")
            .select("occurred_at")
            .eq("workspace_id", wid)
            .order("occurred_at", desc=True)
            .limit(1)
            .execute()
            .data
            or []
        )

    with ThreadPoolExecutor(max_workers=min(8, 1 + 2 * len(workspace_ids))) as pool:
        members_job = pool.submit(members_query)
        policy_jobs = {wid: pool.submit(policies_query, wid) for wid in workspace_ids}
        activity_jobs = {wid: pool.submit(activity_query, wid) for wid in workspace_ids}
        members = members_job.result()
        policies_by_ws = {wid: job.result() for wid, job in policy_jobs.items()}
        activity_by_ws = {wid: job.result() for wid, job in activity_jobs.items()}

    member_count: dict[str, int] = {}
    newest_join: dict[str, str] = {}
    for row in members:
        wid = row["workspace_id"]
        member_count[wid] = member_count.get(wid, 0) + 1
        newest_join[wid] = max(newest_join.get(wid, ""), row["created_at"])
    stats: dict[str, dict[str, Any]] = {}
    for wid in workspace_ids:
        policies = policies_by_ws[wid]
        stamps = [newest_join.get(wid)]
        stamps += [row["updated_at"] for row in policies.data or []]
        stamps += [row["occurred_at"] for row in activity_by_ws[wid]]
        stats[wid] = {
            "memberCount": member_count.get(wid, 0),
            "policyCount": policies.count or 0,
            "lastActivityAt": _latest_timestamp([stamp for stamp in stamps if stamp]),
        }
    return stats


def _latest_timestamp(stamps: list[str]) -> str | None:
    """The newest ISO timestamp, compared as instants (PostgREST offsets can differ)."""
    if not stamps:
        return None
    return max(stamps, key=lambda stamp: datetime.fromisoformat(stamp.replace("Z", "+00:00")))


def _invite(
    admin: Any,
    workspace_id: str,
    user: AuthenticatedUser,
    email_value: str | None,
) -> dict:
    """Invite a registered account. It joins as a reviewer, but only once the
    invited account accepts the invitation itself: until then the membership row
    stays pending and grants no access. A role sent with the invite is never honoured;
    the owner promotes the person after they join."""
    email = (email_value or "").strip().lower()
    if not _is_email(email):
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    duplicate_rows = (
        admin.table("workspace_memberships")
        .select("id,status")
        .eq("workspace_id", workspace_id)
        .eq("email", email)
        .limit(1)
        .execute()
        .data
        or []
    )
    duplicate = duplicate_rows[0] if duplicate_rows else None
    if duplicate:
        if duplicate["status"] == "invited":
            raise HTTPException(
                status_code=409, detail="This person already has a pending invitation."
            )
        raise HTTPException(status_code=409, detail="This email already belongs to the workspace.")
    auth_user = _find_auth_user(email)
    if not auth_user or not auth_user.get("email_confirmed_at"):
        raise HTTPException(
            status_code=404,
            detail="No registered account was found for that email. Email invites only add existing accounts—share a join code for new teammates.",
        )
    try:
        row = (
            admin.table("workspace_memberships")
            .insert(
                {
                    "workspace_id": workspace_id,
                    "user_id": auth_user["id"],
                    "email": email,
                    "display_name": _display_name(auth_user),
                    "role": REVIEWER,
                    "status": "invited",
                    "is_default": False,
                    "invited_by": user.id,
                }
            )
            .select("*")
            .single()
            .execute()
            .data
        )
    except APIError as exc:
        if exc.code == "23505":
            raise HTTPException(
                status_code=409, detail="This email already belongs to the workspace."
            ) from exc
        raise
    notifications.notify(
        auth_user["id"],
        "workspace.invitation_received",
        {
            "name": user.name,
            "workspace_name": notifications.workspace_name(workspace_id),
            "role": "Reviewer",
        },
        workspace_id=workspace_id,
        actor_id=user.id,
        dedupe_key=f"invite:{row['id']}",
    )
    return row


def _list_invites(admin: Any, user: AuthenticatedUser) -> list[dict]:
    """The signed-in account's pending invitations: the workspace's name and who
    sent each one. No other workspace data is exposed."""
    rows = (
        admin.table("workspace_memberships")
        .select("id,workspace_id,invited_by,created_at")
        .eq("user_id", user.id)
        .eq("status", "invited")
        .order("created_at")
        .execute()
        .data
        or []
    )
    if not rows:
        return []
    workspace_rows = {
        row["id"]: row
        for row in (
            admin.table("workspaces")
            .select("id,name,banner_url,banner_placeholder")
            .in_("id", [row["workspace_id"] for row in rows])
            .execute()
            .data
            or []
        )
    }
    inviter_ids = {row["invited_by"] for row in rows if row.get("invited_by")}
    inviters: dict[tuple[str, str], str] = {}
    if inviter_ids:
        inviter_rows = (
            admin.table("workspace_memberships")
            .select("workspace_id,user_id,display_name")
            .in_("user_id", list(inviter_ids))
            .in_("workspace_id", [row["workspace_id"] for row in rows])
            .execute()
            .data
            or []
        )
        inviters = {
            (row["user_id"], row["workspace_id"]): row["display_name"] for row in inviter_rows
        }
    inviter_avatars = avatar_urls_by_user(admin, inviter_ids)
    return [
        {
            "inviteId": row["id"],
            "workspaceId": row["workspace_id"],
            "workspaceName": workspace_rows.get(row["workspace_id"], {}).get("name", "Workspace"),
            **_invite_banner(row["workspace_id"], workspace_rows),
            "invitedBy": inviters.get((row.get("invited_by"), row["workspace_id"]), ""),
            "invitedByAvatarUrl": inviter_avatars.get(row.get("invited_by") or ""),
            "invitedAt": row["created_at"],
        }
        for row in rows
    ]


def _accept_invite(admin: Any, user: AuthenticatedUser, invite_id: str | None) -> dict:
    """The invited account accepts one pending invitation.

    The acceptance is one conditional update — status must still be 'invited' — so a
    double click, a concurrent decline, or an admin cancelling at the same time can
    only ever let one acceptance through. The one-default-per-user rule is honoured,
    and a concurrent default claim falls back to joining without switching defaults.
    """
    invite_id = _uuid(invite_id, "Choose a valid invitation.")
    is_default = not _user_has_other_active_default(admin, user.id, invite_id)
    updates: dict[str, Any] = {
        "status": "active",
        "display_name": user.name,
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if is_default:
        updates["is_default"] = True

    def run(values: dict[str, Any]) -> Any:
        return _maybe_data(
            admin.table("workspace_memberships")
            .update(values)
            .eq("id", invite_id)
            .eq("user_id", user.id)
            .eq("status", "invited")
            .select("id,workspace_id")
            .maybe_single()
            .execute()
        )

    try:
        accepted = _execute_membership_write(lambda: run(updates))
    except APIError as error:
        if not (updates.get("is_default") and _is_default_index_conflict(error)):
            raise
        # Another membership became this user's default while the invitation was
        # being accepted; join without switching defaults.
        accepted = _execute_membership_write(lambda: run({**updates, "is_default": False}))
    if not accepted:
        _raise_invite_conflict(admin, user, invite_id)
    logger.info(
        "Workspace invitation accepted membership_id=%s workspace_id=%s user_id=%s",
        invite_id,
        accepted["workspace_id"],
        user.id,
    )
    notifications.notify_workspace(
        accepted["workspace_id"],
        "workspace.invitation_answered",
        actor_id=user.id,
        data={"name": user.name, "answer": "accepted"},
        dedupe_key=f"invite-answered:{invite_id}",
    )
    policy_reading.request_reads_for_member(accepted["workspace_id"], user.id)
    return {"success": True, "workspaceId": accepted["workspace_id"]}


def _decline_invite(admin: Any, user: AuthenticatedUser, invite_id: str | None) -> dict:
    """The invited account declines: the pending row is removed, so the workspace can
    invite them again later."""
    invite_id = _uuid(invite_id, "Choose a valid invitation.")
    declined = (
        admin.table("workspace_memberships")
        .delete()
        .eq("id", invite_id)
        .eq("user_id", user.id)
        .eq("status", "invited")
        .select("id,workspace_id")
        .execute()
        .data
    )
    if not declined:
        _raise_invite_conflict(admin, user, invite_id)
    notifications.notify_workspace(
        declined[0]["workspace_id"],
        "workspace.invitation_answered",
        actor_id=user.id,
        data={"name": user.name, "answer": "declined"},
        dedupe_key=f"invite-answered:{invite_id}",
    )
    return {"success": True}


def _raise_invite_conflict(admin: Any, user: AuthenticatedUser, invite_id: str) -> None:
    """Distinguish an invitation that was already used from one that is gone."""
    current = _maybe_data(
        admin.table("workspace_memberships")
        .select("id,status")
        .eq("id", invite_id)
        .eq("user_id", user.id)
        .maybe_single()
        .execute()
    )
    if current and current["status"] == "active":
        raise HTTPException(status_code=409, detail="You already belong to this workspace.")
    raise HTTPException(
        status_code=404, detail="This invitation is no longer available. Ask for a new one."
    )


def _find_auth_user(email: str) -> dict | None:
    settings = get_settings()
    headers = {
        "apikey": settings.supabase_service_role_key,
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
    }
    for page in range(1, 21):
        response = httpx.get(
            f"{settings.supabase_url}/auth/v1/admin/users",
            params={"page": page, "per_page": 1000},
            headers=headers,
            timeout=15,
        )
        response.raise_for_status()
        users = response.json().get("users", [])
        matched = next((user for user in users if (user.get("email") or "").lower() == email), None)
        if matched or len(users) < 1000:
            return matched
    return None


_FORBIDDEN_EMAIL_CHARS = set('<>()[]\\,;:"\x00')


def _is_email(value: str) -> bool:
    """name@domain.tld without whitespace or illegal characters. Plain string checks stay linear."""
    # 254 characters is the longest address a mailbox can have (RFC 5321).
    if len(value) > 254 or any(
        character.isspace() or character in _FORBIDDEN_EMAIL_CHARS or ord(character) < 32
        for character in value
    ):
        return False
    local, sep, domain = value.partition("@")
    if not sep or not local or "@" in domain:
        return False
    if local.startswith(".") or local.endswith(".") or ".." in local:
        return False
    labels = domain.split(".")
    if len(labels) < 2:
        return False
    return all(label and not label.startswith("-") and not label.endswith("-") for label in labels)


def _display_name(user: dict | None) -> str:
    if not user:
        return ""
    metadata = user.get("user_metadata") or {}
    return str(
        metadata.get("full_name") or metadata.get("name") or (user.get("email") or "").split("@")[0]
    )


def _execute_membership_write(operation: Callable[[], Any]) -> Any:
    try:
        return operation()
    except APIError as error:
        if OWNER_REQUIRED in (error.message or ""):
            raise HTTPException(status_code=409, detail=OWNER_REQUIRED) from error
        raise


def _user_has_other_active_default(admin: Any, user_id: str | None, exclude_id: str) -> bool:
    if not user_id:
        return True
    rows = (
        admin.table("workspace_memberships")
        .select("id")
        .eq("user_id", user_id)
        .eq("status", "active")
        .eq("is_default", True)
        .neq("id", exclude_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return bool(rows)


def _is_default_index_conflict(error: APIError) -> bool:
    detail = f"{error.message or ''} {error.details or ''}"
    return error.code == "23505" and ONE_DEFAULT_INDEX in detail


def _update_membership_status(
    admin: Any, workspace_id: str, member_id: str, updates: dict[str, Any]
) -> Any:
    def run(values: dict[str, Any]) -> Any:
        return _maybe_data(
            admin.table("workspace_memberships")
            .update(values)
            .eq("id", member_id)
            .eq("workspace_id", workspace_id)
            .select("id,status,user_id")
            .maybe_single()
            .execute()
        )

    try:
        return _execute_membership_write(lambda: run(updates))
    except APIError as error:
        if updates.get("is_default") and _is_default_index_conflict(error):
            return _execute_membership_write(lambda: run({**updates, "is_default": False}))
        raise


def _uuid(value: str | None, message: str) -> str:
    if not value or not re.fullmatch(
        r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", value, flags=re.I
    ):
        raise HTTPException(status_code=400, detail=message)
    return value


def _hash_code(code: str) -> str:
    normalized = re.sub(r"[^A-Z0-9]", "", code.strip().upper())
    if not re.fullmatch(r"PD[A-F0-9]{24}", normalized):
        return ""
    return hashlib.sha256(normalized.encode()).hexdigest()


def _join_code_cipher() -> Fernet:
    settings = get_settings()
    secret = settings.join_code_encryption_key or settings.supabase_service_role_key
    if not secret:
        raise HTTPException(status_code=503, detail="Join code recovery is not configured.")
    key = base64.urlsafe_b64encode(
        hashlib.sha256(b"policydesk-join-code-v1:" + secret.encode()).digest()
    )
    return Fernet(key)


def _maybe_data(response: Any) -> Any:
    # maybe_single() returns no response object at all when nothing matches.
    return response.data if response is not None else None
