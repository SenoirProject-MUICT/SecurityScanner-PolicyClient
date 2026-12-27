"""Policy read confirmations ("I have read this", KAN-79)."""

from typing import Any

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.permissions import (
    NOT_A_MEMBER,
    require_reviewer_or_above,
    require_security_admin_or_owner,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import policies as policy_repo
from policydesk_api.repositories import policy_reading as reading_repo
from policydesk_api.services.avatars import add_avatar_urls

POLICY_NOT_FOUND = "This policy could not be found. Refresh the page and try again."
MANAGE_READ_CONFIRMATIONS = (
    "Only a security admin or the owner can change read confirmation settings."
)
VIEW_READ_CONFIRMATIONS = (
    "Only a security admin or the owner can see who has confirmed reading this policy."
)


def _latest_by_key(rows: list[dict], key: str) -> dict[str, dict]:
    latest: dict[str, dict] = {}
    for row in rows:
        item_key = row.get(key)
        if not item_key:
            continue
        existing = latest.get(item_key)
        if existing is None or int(row.get("policy_version") or 0) > int(
            existing.get("policy_version") or 0
        ):
            latest[item_key] = row
    return latest


def _get_policy(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> dict:
    policy = policy_repo.get_policy_row(user.supabase, policy_id, workspace_id)
    if not policy:
        raise HTTPException(status_code=404, detail=POLICY_NOT_FOUND)
    return policy


def _my_state(
    required: bool,
    status: str,
    current_version: int,
    latest_row: dict | None,
) -> dict:
    confirmed_version = int(latest_row["policy_version"]) if latest_row else None
    confirmed_at = latest_row.get("confirmed_at") if latest_row else None
    confirmed = confirmed_version == current_version
    return {
        "confirmed": confirmed,
        "confirmedVersion": confirmed_version,
        "confirmedAt": confirmed_at,
        "needsConfirmation": bool(required and status == "active" and not confirmed),
    }


def attach_my_read_confirmations(
    client: Any,
    workspace_id: str,
    user_id: str,
    policies: list[dict],
    raw_rows: list[dict],
) -> list[dict]:
    """Attach the caller's own read-confirmation fields to each policy dict in ``policies``."""
    if not policies:
        return policies
    raw_by_id = {row["id"]: row for row in raw_rows}
    latest_by_policy = _latest_by_key(
        reading_repo.list_my_confirmation_rows(client, workspace_id, user_id),
        "policy_id",
    )
    for policy in policies:
        raw = raw_by_id.get(policy["id"], {})
        required = bool(raw.get("read_confirmation_required"))
        current_version = int(raw.get("read_confirmation_version") or 1)
        state = _my_state(
            required, policy["status"], current_version, latest_by_policy.get(policy["id"])
        )
        policy["readConfirmationRequired"] = required
        policy["readConfirmationVersion"] = current_version
        policy["readConfirmedVersion"] = state["confirmedVersion"]
        policy["readConfirmedAt"] = state["confirmedAt"]
        policy["needsReadConfirmation"] = state["needsConfirmation"]
    return policies


def set_read_confirmation_required(
    user: AuthenticatedUser, workspace_id: str, policy_id: str, required: bool
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, MANAGE_READ_CONFIRMATIONS)
    policy = _get_policy(user, workspace_id, policy_id)
    current_version = int(policy.get("read_confirmation_version") or 1)
    if bool(policy.get("read_confirmation_required")) == required:
        return {
            "policyId": policy["id"],
            "workspaceId": policy["workspace_id"],
            "required": required,
            "readConfirmationVersion": current_version,
        }
    updated = reading_repo.set_read_confirmation_required(
        get_admin_client(), workspace_id, policy_id, required
    )
    if not updated:
        raise HTTPException(status_code=404, detail=POLICY_NOT_FOUND)
    return {
        "policyId": updated["id"],
        "workspaceId": updated["workspace_id"],
        "required": bool(updated.get("read_confirmation_required")),
        "readConfirmationVersion": int(updated.get("read_confirmation_version") or 1),
    }


def confirm_policy_read(
    user: AuthenticatedUser, workspace_id: str, policy_id: str, expected_version: int
) -> dict:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    result = reading_repo.confirm_policy_read(
        get_admin_client(), workspace_id, policy_id, user.id, expected_version
    )
    outcome = result.get("result")
    if outcome in ("confirmed", "already_confirmed"):
        return {
            "policyId": policy_id,
            "workspaceId": workspace_id,
            "policyVersion": int(result["policy_version"]),
            "confirmedAt": result["confirmed_at"],
            "alreadyConfirmed": outcome == "already_confirmed",
        }
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail=POLICY_NOT_FOUND)
    if outcome == "not_a_member":
        raise HTTPException(status_code=403, detail=NOT_A_MEMBER)
    if outcome == "not_required":
        raise HTTPException(
            status_code=409,
            detail={
                "reason": "not_required",
                "message": "This policy does not ask people to confirm reading it.",
            },
        )
    if outcome == "not_active":
        raise HTTPException(
            status_code=409,
            detail={
                "reason": "not_active",
                "message": "This policy is off. You don't need to confirm.",
            },
        )
    if outcome == "version_conflict":
        raise HTTPException(
            status_code=409,
            detail={
                "reason": "version_changed",
                "currentVersion": int(result["current_version"]),
                "message": "This policy changed while you were reading it. Read the latest version, then confirm.",
            },
        )
    if outcome == "invalid_version":
        raise HTTPException(status_code=422, detail="Policy version must be at least 1.")
    raise HTTPException(status_code=500, detail="Could not save your confirmation. Try again.")


def get_my_read_confirmation(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> dict:
    """Caller's own read-confirmation state for one policy. Never exposes other members."""
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    policy = _get_policy(user, workspace_id, policy_id)
    required = bool(policy.get("read_confirmation_required"))
    current_version = int(policy.get("read_confirmation_version") or 1)
    rows = reading_repo.list_my_policy_confirmation_rows(
        user.supabase, workspace_id, policy_id, user.id
    )
    latest = max(rows, key=lambda r: int(r.get("policy_version") or 0)) if rows else None
    return {
        "policyId": policy["id"],
        "workspaceId": policy["workspace_id"],
        "required": required,
        "status": policy["status"],
        "readConfirmationVersion": current_version,
        "mine": _my_state(required, policy["status"], current_version, latest),
    }


def list_read_confirmations(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> dict:
    """Active members split into confirmed (current version) and pending. Owner/admin only."""
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, VIEW_READ_CONFIRMATIONS)
    policy = _get_policy(user, workspace_id, policy_id)
    admin = get_admin_client()
    current_version = int(policy.get("read_confirmation_version") or 1)
    members = [
        member
        for member in reading_repo.list_active_member_rows(admin, workspace_id)
        if member.get("user_id")
    ]
    latest_by_user = _latest_by_key(
        reading_repo.list_policy_confirmation_rows(admin, workspace_id, policy_id),
        "user_id",
    )
    profile_names = reading_repo.list_profile_names(
        admin, [member["user_id"] for member in members]
    )

    confirmed: list[dict] = []
    pending: list[dict] = []
    for member in members:
        uid = member["user_id"]
        fallback = (member.get("display_name") or "").strip() or "Unknown member"
        latest = latest_by_user.get(uid)
        confirmed_version = int(latest["policy_version"]) if latest else None
        confirmed_at = latest.get("confirmed_at") if latest else None
        entry = {
            "userId": uid,
            "displayName": profile_names.get(uid) or fallback,
            "role": member.get("role") or "reviewer",
            "avatarUrl": None,
            "confirmedVersion": confirmed_version,
            "confirmedAt": confirmed_at,
        }
        if confirmed_version == current_version:
            confirmed.append(entry)
        else:
            pending.append(entry)

    add_avatar_urls(admin, confirmed + pending, id_key="userId", out_key="avatarUrl")
    confirmed.sort(
        key=lambda e: (e["confirmedAt"] or "", e["displayName"].lower(), e["userId"]), reverse=True
    )
    pending.sort(key=lambda e: (e["displayName"].lower(), e["userId"]))

    return {
        "policyId": policy["id"],
        "workspaceId": policy["workspace_id"],
        "required": bool(policy.get("read_confirmation_required")),
        "status": policy["status"],
        "readConfirmationVersion": current_version,
        "confirmedCount": len(confirmed),
        "totalCount": len(confirmed) + len(pending),
        "confirmed": confirmed,
        "pending": pending,
    }
