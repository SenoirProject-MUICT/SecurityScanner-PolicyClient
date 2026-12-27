"""Policy read confirmations and request/remind messages ("I have read this", KAN-79, KAN-84)."""

import logging
from datetime import UTC, datetime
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
from policydesk_api.services import notifications
from policydesk_api.services.avatars import add_avatar_urls

logger = logging.getLogger("policydesk.api.policy_reading")

EVENT_TYPE = "workspace.policy_read_required"
TITLE_LIMIT = 140
REQUEST_PREFIX = "Please read “"
REQUEST_SUFFIX = "” and confirm"
REMINDER_PREFIX = "Reminder: please read “"
REMINDER_SUFFIX = "”"

POLICY_NOT_FOUND = "This policy could not be found. Refresh the page and try again."
MANAGE_READ_CONFIRMATIONS = (
    "Only a security admin or the owner can change read confirmation settings."
)
VIEW_READ_CONFIRMATIONS = (
    "Only a security admin or the owner can see who has confirmed reading this policy."
)
REMIND_READ_CONFIRMATIONS = (
    "Only a security admin or the owner can remind people to read this policy."
)
REMINDED_TODAY = "Reminded today. You can remind them again tomorrow."


def _format_title(name: str, prefix: str, suffix: str) -> str:
    clean = " ".join((name or "").split()) or "Untitled policy"
    max_length = max(TITLE_LIMIT - len(prefix) - len(suffix), 1)
    if len(clean) > max_length:
        clean = clean[: max_length - 1].rstrip() + "…"
    return f"{prefix}{clean}{suffix}"


def format_request_title(name: str) -> str:
    """Request title matching the approved plan, kept within the 140-character DB limit."""
    return _format_title(name, REQUEST_PREFIX, REQUEST_SUFFIX)


def format_reminder_title(name: str) -> str:
    """Reminder title matching the approved plan, kept within the 140-character DB limit."""
    return _format_title(name, REMINDER_PREFIX, REMINDER_SUFFIX)


def request_key(policy_id: str, version: int) -> str:
    """Deduplication key unique per policy and read-confirmation version."""
    return f"policy-read:{policy_id}:{version}"


def reminder_key(policy_id: str, version: int, reminded_at: str) -> str:
    """Deduplication key scoped to one claimed reminder round."""
    stamp = int(datetime.fromisoformat(reminded_at).astimezone(UTC).timestamp())
    return f"policy-read-remind:{policy_id}:{version}:{stamp}"


def _clean_policy_name(name: str) -> str:
    return " ".join((name or "").split()) or "Untitled policy"


def _cleanup_removed_recipients(
    admin: Any, workspace_id: str, dedupe_key: str, written_user_ids: list[str]
) -> tuple[list[str], set[str]]:
    """Re-read active members after writing and delete rows for anyone removed meanwhile.

    Returns ``(remaining_user_ids, active_ids)``.
    """
    active_ids = {
        member["user_id"]
        for member in reading_repo.list_active_member_rows(admin, workspace_id)
        if member.get("user_id")
    }
    if not written_user_ids:
        return [], active_ids
    gone = [uid for uid in written_user_ids if uid not in active_ids]
    if gone:
        reading_repo.delete_notifications_for_users(admin, workspace_id, dedupe_key, gone)
    remaining = [uid for uid in written_user_ids if uid in active_ids]
    return remaining, active_ids


def _delete_stale_unread(
    admin: Any, workspace_id: str, policy_id: str, version: int, user_ids: list[str]
) -> None:
    if not user_ids:
        return
    try:
        reading_repo.delete_stale_read_notifications(
            admin, workspace_id, policy_id, version, user_ids
        )
    except Exception:
        logger.exception(
            "Stale read notification cleanup failed policy_id=%s workspace_id=%s",
            policy_id,
            workspace_id,
        )


def request_reads_for_policy(policy: dict | None, *, actor_id: str | None = None) -> int:
    """Send one request message to every unconfirmed active member for an active required policy.

    Never raises: a failed message must not undo the policy change that caused it.
    """
    if (
        not policy
        or not policy.get("read_confirmation_required")
        or policy.get("status") != "active"
    ):
        return 0
    try:
        admin = get_admin_client()
        workspace_id = policy["workspace_id"]
        policy_id = policy["id"]
        version = int(policy.get("read_confirmation_version") or 1)
        members = reading_repo.list_active_member_rows(admin, workspace_id)
        confirmed = reading_repo.list_confirmed_user_ids(admin, workspace_id, policy_id, version)
        recipients = [
            member["user_id"]
            for member in members
            if member.get("user_id") and member["user_id"] not in confirmed
        ]
        if not recipients:
            return 0
        name = _clean_policy_name(str(policy.get("name") or ""))
        key = request_key(policy_id, version)
        written = notifications.notify_many_written(
            recipients,
            EVENT_TYPE,
            {"policy_id": policy_id, "policy": name, "version": version},
            workspace_id=workspace_id,
            actor_id=actor_id,
            dedupe_key=key,
            title=format_request_title(name),
        )
        if not written:
            return 0
        remaining, _ = _cleanup_removed_recipients(admin, workspace_id, key, written)
        _delete_stale_unread(admin, workspace_id, policy_id, version, remaining)
        return len(remaining)
    except Exception:
        logger.exception(
            "Read confirmation request failed policy_id=%s workspace_id=%s",
            policy.get("id"),
            policy.get("workspace_id"),
        )
        return 0


def request_reads_for_policies(
    workspace_id: str, policy_ids: list[str], *, actor_id: str | None = None
) -> int:
    """Send request messages for newly active policies, rechecking active members after writes.

    Never raises.
    """
    if not policy_ids:
        return 0
    try:
        admin = get_admin_client()
        policies = [
            policy
            for policy in reading_repo.list_required_active_policy_rows(
                admin, workspace_id, policy_ids
            )
            if policy.get("status") == "active" and policy.get("read_confirmation_required")
        ]
        if not policies:
            return 0
        member_ids = [
            member["user_id"]
            for member in reading_repo.list_active_member_rows(admin, workspace_id)
            if member.get("user_id")
        ]
        if not member_ids:
            return 0
        sent = 0
        for policy in policies:
            if not member_ids:
                break
            policy_id = policy["id"]
            version = int(policy.get("read_confirmation_version") or 1)
            confirmed = reading_repo.list_confirmed_user_ids(
                admin, workspace_id, policy_id, version
            )
            recipients = [uid for uid in member_ids if uid not in confirmed]
            if not recipients:
                continue
            name = _clean_policy_name(str(policy.get("name") or ""))
            key = request_key(policy_id, version)
            written = notifications.notify_many_written(
                recipients,
                EVENT_TYPE,
                {"policy_id": policy_id, "policy": name, "version": version},
                workspace_id=workspace_id,
                actor_id=actor_id,
                dedupe_key=key,
                title=format_request_title(name),
            )
            if not written:
                continue
            remaining, active_ids = _cleanup_removed_recipients(admin, workspace_id, key, written)
            member_ids = [uid for uid in member_ids if uid in active_ids]
            _delete_stale_unread(admin, workspace_id, policy_id, version, remaining)
            sent += len(remaining)
        return sent
    except Exception:
        logger.exception(
            "Bulk read confirmation requests failed workspace_id=%s",
            workspace_id,
        )
        return 0


def request_reads_for_member(workspace_id: str, user_id: str) -> int:
    """Ask a newly active member to read every active required policy they have not confirmed.

    Never raises.
    """
    try:
        admin = get_admin_client()
        policies = [
            policy
            for policy in reading_repo.list_required_active_policy_rows(admin, workspace_id)
            if policy.get("status") == "active" and policy.get("read_confirmation_required")
        ]
        if not policies:
            return 0
        latest_by_policy = _latest_by_key(
            reading_repo.list_my_confirmation_rows(admin, workspace_id, user_id),
            "policy_id",
        )
        written_policies: list[tuple[str, int, str]] = []
        for policy in policies:
            policy_id = policy["id"]
            version = int(policy.get("read_confirmation_version") or 1)
            latest = latest_by_policy.get(policy_id)
            if latest and int(latest.get("policy_version") or 0) == version:
                continue
            name = _clean_policy_name(str(policy.get("name") or ""))
            key = request_key(policy_id, version)
            written = notifications.notify_many_written(
                [user_id],
                EVENT_TYPE,
                {"policy_id": policy_id, "policy": name, "version": version},
                workspace_id=workspace_id,
                dedupe_key=key,
                title=format_request_title(name),
            )
            if written:
                written_policies.append((policy_id, version, key))
        if not written_policies:
            return 0
        active_ids = {
            member["user_id"]
            for member in reading_repo.list_active_member_rows(admin, workspace_id)
            if member.get("user_id")
        }
        if user_id not in active_ids:
            for _policy_id, _version, key in written_policies:
                reading_repo.delete_notifications_for_users(admin, workspace_id, key, [user_id])
            return 0
        for policy_id, version, _key in written_policies:
            _delete_stale_unread(admin, workspace_id, policy_id, version, [user_id])
        return len(written_policies)
    except Exception:
        logger.exception(
            "Member read confirmation requests failed workspace_id=%s user_id=%s",
            workspace_id,
            user_id,
        )
        return 0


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
    if required:
        request_reads_for_policy(updated, actor_id=user.id)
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


def remind_read_confirmations(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> dict:
    """Send a once-a-day reminder to unconfirmed active members. Owner/security admin only."""
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, REMIND_READ_CONFIRMATIONS)
    admin = get_admin_client()
    claim = reading_repo.claim_policy_read_reminder(admin, workspace_id, policy_id, user.id)
    outcome = claim.get("result")
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail=POLICY_NOT_FOUND)
    if outcome == "forbidden":
        raise HTTPException(status_code=403, detail=REMIND_READ_CONFIRMATIONS)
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
    if outcome == "cooldown":
        raise HTTPException(
            status_code=409,
            detail={
                "reason": "cooldown",
                "nextRemindAt": claim.get("next_remind_at"),
                "message": REMINDED_TODAY,
            },
        )
    if outcome == "nobody_pending":
        return {
            "policyId": policy_id,
            "workspaceId": workspace_id,
            "readConfirmationVersion": int(claim.get("read_confirmation_version") or 1),
            "remindedCount": 0,
            "pendingCount": 0,
            "nextRemindAt": claim.get("next_remind_at"),
        }
    if outcome != "claimed":
        raise HTTPException(status_code=500, detail="Couldn’t send the reminder. Try again.")

    version = int(claim.get("read_confirmation_version") or 1)
    pending_ids = [uid for uid in (claim.get("pending_user_ids") or []) if uid]
    name = _clean_policy_name(str(claim.get("policy_name") or ""))
    reminded_at = str(claim["reminded_at"])
    key = reminder_key(policy_id, version, reminded_at)
    try:
        written = notifications.notify_many_written(
            pending_ids,
            EVENT_TYPE,
            {"policy_id": policy_id, "policy": name, "version": version, "reminder": True},
            workspace_id=workspace_id,
            actor_id=user.id,
            dedupe_key=key,
            title=format_reminder_title(name),
            raise_on_error=True,
        )
    except Exception as error:
        logger.exception(
            "Read confirmation reminder failed policy_id=%s workspace_id=%s",
            policy_id,
            workspace_id,
        )
        try:
            reading_repo.release_policy_read_reminder(admin, workspace_id, policy_id, reminded_at)
        except Exception:
            logger.exception(
                "Could not release reminder slot policy_id=%s workspace_id=%s",
                policy_id,
                workspace_id,
            )
        raise HTTPException(
            status_code=503, detail="Couldn’t send the reminder. Try again."
        ) from error

    reminded_count = len(written)
    if written:
        try:
            remaining, _ = _cleanup_removed_recipients(admin, workspace_id, key, written)
            reminded_count = len(remaining)
        except Exception:
            logger.exception(
                "Post-reminder active member cleanup failed policy_id=%s workspace_id=%s",
                policy_id,
                workspace_id,
            )
    return {
        "policyId": policy_id,
        "workspaceId": workspace_id,
        "readConfirmationVersion": version,
        "remindedCount": reminded_count,
        "pendingCount": len(pending_ids),
        "nextRemindAt": claim.get("next_remind_at"),
    }
