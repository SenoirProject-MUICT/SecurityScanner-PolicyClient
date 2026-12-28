import logging
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.audit_actor import record_note
from policydesk_api.core.permissions import (
    require_reviewer_or_above,
    require_security_admin_or_owner,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import labels as label_repository
from policydesk_api.repositories import policies as repository
from policydesk_api.repositories.memberships import get_membership_row
from policydesk_api.schemas.policy import MAX_POLICY_LABELS, PolicyBulkInput, PolicyEditableFields
from policydesk_api.services import notifications, policy_reading
from policydesk_api.services.avatars import add_avatar_urls
from policydesk_api.services.creators import add_creator_details

logger = logging.getLogger("policydesk.api.policies")

# Changing any of these after review invalidates the approval decision. Labels only sort the
# library, so changing them alone keeps it. A field added later counts unless it is excluded here
# and in the database's enforce_policy_version_bump.
MATERIAL_FIELDS = tuple(name for name in PolicyEditableFields.model_fields if name != "labels")
APPROVED_STATUSES = ("active", "inactive")
REVIEW_OFF = "Policy review is turned off for this workspace."
CONFLICT_DETAIL = (
    "This policy changed while you were working on it. Refresh to see the latest version."
)
BASE_LABELS_REQUIRED = (
    "Send baseLabels, the labels you loaded, to change the labels of an approved policy."
)
# The database's own refusal, when review is switched on while a changed policy is being saved.
APPROVE_AGAIN = "A changed policy has to be approved again."
# And when a label the save adds was renamed, merged or deleted while it was being written.
LABEL_GONE = "A label was changed while this policy was being saved."
WRITE_POLICIES = "Only a security admin or the owner can change policies."


def list_policies(user: AuthenticatedUser, workspace_id: str) -> list[dict]:
    """List workspace policies enriched with creator avatar URL, current role, and display name.

    ``createdByRole`` comes from active membership in ``workspace_id`` (``None`` for former
    authors). ``createdByName`` uses ``profiles.display_name`` for active members and falls
    back to the stored ``createdBy`` snapshot for former authors or missing profile names.
    """
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    admin = get_admin_client()
    rows = repository.list_policy_rows(user.supabase, workspace_id)
    policies = [_map_policy(row) for row in rows]
    add_avatar_urls(admin, policies, id_key="ownerId", out_key="createdByAvatarUrl")
    policies = add_creator_details(admin, workspace_id, policies)
    return policy_reading.attach_my_read_confirmations(
        user.supabase, workspace_id, user.id, policies, rows
    )


def list_policy_page(
    client: Any,
    workspace_id: str,
    *,
    status: str = "active",
    as_of: str | None = None,
    severity: str | None = None,
    limit: int = 50,
    offset: int = 0,
    include_people: bool = True,
) -> dict:
    """Return a paginated list of policies using an already-authorized DB client.

    ``include_people=False`` is for API key callers: the author, owner and submitter are blanked
    (``ownerId`` and ``createdBy`` empty, ``submittedBy`` null) and the picture lookup is skipped,
    so no workspace member's id or name leaves the platform through a key. The fields stay in the
    response shape, so clients written against it keep decoding."""
    effective_date = (as_of or _utc_today()) if status == "active" else None
    rows, total = repository.list_policy_page(
        client,
        workspace_id,
        status=status,
        as_of=effective_date,
        severity=severity,
        limit=limit,
        offset=offset,
    )
    items = [_map_policy(row) for row in rows]
    if include_people:
        items = add_avatar_urls(
            get_admin_client(), items, id_key="ownerId", out_key="createdByAvatarUrl"
        )
    else:
        for item in items:
            item.update({"ownerId": "", "createdBy": "", "submittedBy": None})
    return {"items": items, "limit": limit, "offset": offset, "total": total}


def create_policy(user: AuthenticatedUser, workspace_id: str, payload: Any) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_POLICIES)
    values = payload.model_dump(by_alias=False)
    local_date = values.pop("local_date", None)
    picked = {label.lower() for label in values.pop("picked_labels", None) or []}
    values["status"] = _resolve_status(user, workspace_id, values["status"])
    values.update(
        {"workspace_id": workspace_id, "owner_id": user.id, "created_by": user.name, "version": 1}
    )
    if values["status"] == "pending":
        values.update({"submitted_by": user.id, "submitted_at": _now()})
    # A picked label that has gone is refused; any other name the library lacks is new.
    required = _require_existing_labels(
        user,
        workspace_id,
        [label for label in values["labels"] if label.lower() in picked],
        values["labels"],
    )
    policy = _write(
        lambda: repository.create_policy_row(get_admin_client(), values, required_labels=required)
    )
    _record_activity(user, policy, "added")
    for activity_type in _activity_entries(policy, local_date):
        _record_activity(user, policy, activity_type)
    if policy["status"] == "pending":
        _record_event(user, policy, "submitted")
        _notify_policy_waiting(user, policy)
    elif policy["status"] == "active":
        _record_event(user, policy, "published")
        _record_policy_neutral_event(user, policy, "workspace.policy_published")
    return _map_policy(policy)


def update_policy(user: AuthenticatedUser, workspace_id: str, policy_id: str, payload: Any) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_POLICIES)
    existing = _get_policy(user, workspace_id, policy_id)
    if existing["version"] != payload.expected_version:
        raise HTTPException(status_code=409, detail=CONFLICT_DETAIL)
    values = payload.model_dump(by_alias=False)
    local_date = values.pop("local_date", None)
    expected_version = values.pop("expected_version")
    requested_status = values.pop("status")
    base_labels = values.pop("base_labels", None)
    current_labels = existing.get("labels") or []
    # An update never creates a label: a name it adds must exist, or it was renamed, merged or
    # deleted and saving would bring it back. ``required_labels`` are checked again on write.
    if base_labels is not None:
        values["labels"], required_labels = _apply_label_changes(
            user, workspace_id, current_labels, base_labels, values["labels"]
        )
    else:
        current_keys = {label.lower() for label in current_labels}
        added = [label for label in values["labels"] if label.lower() not in current_keys]
        required_labels = _require_existing_labels(
            user, workspace_id, added, added, refused=_label_missing
        )
    # Omitted severity means "unchanged": inherit the stored value so a text-only edit never
    # changes it, and the material comparison below sees the real value.
    if values.get("severity") is None:
        values["severity"] = existing.get("severity") or "medium"
    review_enabled = repository.get_review_enabled(user.supabase, workspace_id)
    was_approved = existing["status"] in APPROVED_STATUSES
    content_changed = _material_values(existing) != _material_values(values)
    labels_changed = sorted(existing.get("labels") or []) != sorted(values["labels"])
    if was_approved and labels_changed and base_labels is None:
        # A label save does not move the version, so a full list could silently undo one.
        raise HTTPException(status_code=409, detail=BASE_LABELS_REQUIRED)
    if was_approved and not content_changed:
        # Nothing reviewed has changed, so the existing approval still stands.
        if not labels_changed:
            return _map_policy(existing)
        if requested_status != "draft":
            return _save_labels_only(
                user, existing, values["labels"], expected_version, required_labels
            )
    # In any other save a label change is an edit like the rest: a policy that is not approved,
    # or is being taken back to draft, gets a new version for it.
    material = content_changed or labels_changed

    if review_enabled:
        status = "draft" if requested_status == "draft" else "pending"
    elif was_approved:
        # Without review an edit never turns a policy on or off; only admins do that.
        if requested_status == "draft":
            raise HTTPException(
                status_code=409,
                detail="Policy review is off, so a published policy can't go back to draft. Save your changes, or ask an admin to turn the policy off.",
            )
        status = existing["status"]
    else:
        status = "draft" if requested_status == "draft" else "active"

    # A change of status alone writes no content, so it cannot undo a label change made meanwhile.
    updates = dict(values, status=status, version=existing["version"] + 1) if material else {}
    updates["status"] = status
    is_new_submission = status == "pending" and (existing["status"] != "pending" or material)
    if is_new_submission:
        updates.update({"submitted_by": user.id, "submitted_at": _now()})
    elif status == "draft":
        updates.update({"submitted_by": None, "submitted_at": None})
    policy = _transition(
        user,
        existing,
        [existing["status"]],
        updates,
        expected_version=expected_version,
        required_labels=required_labels,
    )

    for activity_type in _activity_entries(policy, local_date):
        _record_activity(user, policy, activity_type)
    if review_enabled and material and was_approved:
        _record_event(
            user,
            policy,
            "reopened",
            "Edited after approval; the policy no longer applies until it is approved again.",
        )
    if is_new_submission:
        _record_event(user, policy, "submitted")
        _notify_policy_waiting(user, policy)
    if not review_enabled and status != "draft":
        _record_event(user, policy, "published")
    if existing["status"] == "active" and policy["status"] == "active" and content_changed:
        _notify_policy_changed(user, policy)
    elif existing["status"] != "active" and policy["status"] == "active":
        _record_policy_neutral_event(user, policy, "workspace.policy_published")
    became_active = existing["status"] != "active" and policy["status"] == "active"
    read_version_changed = int(policy.get("read_confirmation_version") or 1) != int(
        existing.get("read_confirmation_version") or 1
    )
    if (
        policy["status"] == "active"
        and policy.get("read_confirmation_required")
        and (became_active or read_version_changed)
    ):
        policy_reading.request_reads_for_policy(policy, actor_id=user.id)
    return _map_policy(policy)


def publish_policy(
    user: AuthenticatedUser, workspace_id: str, policy_id: str, local_date: str | None = None
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_POLICIES)
    if repository.get_review_enabled(user.supabase, workspace_id):
        raise HTTPException(
            status_code=409,
            detail="Policy review is on for this workspace. Submit the policy for approval instead.",
        )
    existing = _get_policy(user, workspace_id, policy_id)
    if existing["status"] != "draft":
        raise HTTPException(status_code=409, detail="Only draft policies can be published.")
    policy = _transition(user, existing, ["draft"], {"status": "active"})
    for activity_type in _activity_entries(policy, local_date):
        _record_activity(user, policy, activity_type)
    _record_event(user, policy, "published")
    _record_policy_neutral_event(user, policy, "workspace.policy_published")
    policy_reading.request_reads_for_policy(policy, actor_id=user.id)
    return _map_policy(policy)


def submit_policy(
    user: AuthenticatedUser,
    workspace_id: str,
    policy_id: str,
    note: str,
    expected_version: int | None = None,
) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_POLICIES)
    _require_review(user, workspace_id)
    existing = _get_policy(user, workspace_id, policy_id)
    if existing["status"] not in ("draft", "rejected"):
        raise HTTPException(
            status_code=409, detail="Only draft or rejected policies can be submitted for approval."
        )
    if expected_version is not None and existing["version"] != expected_version:
        raise HTTPException(status_code=409, detail=CONFLICT_DETAIL)
    record_note(note)
    policy = _transition(
        user,
        existing,
        ["draft", "rejected"],
        {"status": "pending", "submitted_by": user.id, "submitted_at": _now()},
        expected_version=expected_version,
    )
    _record_event(user, policy, "submitted", note)
    _notify_policy_waiting(user, policy)
    return _map_policy(policy)


def approve_policy(
    user: AuthenticatedUser,
    workspace_id: str,
    policy_id: str,
    note: str,
    expected_version: int,
    local_date: str | None = None,
) -> dict:
    _require_writer(user, workspace_id)
    _require_review(user, workspace_id)
    existing = _get_policy(user, workspace_id, policy_id)
    if existing["status"] != "pending":
        raise HTTPException(
            status_code=409, detail="Only policies waiting for approval can be approved."
        )
    if existing["version"] != expected_version:
        raise HTTPException(status_code=409, detail=CONFLICT_DETAIL)
    # Separation of duties: someone else who can approve must do it, unless the
    # submitter is the only security admin or owner in the workspace.
    self_approved = existing.get("submitted_by") == user.id
    if self_approved and repository.count_active_writers(get_admin_client(), workspace_id) > 1:
        raise HTTPException(
            status_code=403,
            detail="Another security admin or the owner must approve a policy you submitted.",
        )
    record_note(note)
    policy = _transition(
        user, existing, ["pending"], {"status": "active"}, expected_version=expected_version
    )
    for activity_type in _activity_entries(policy, local_date):
        _record_activity(user, policy, activity_type)
    _record_event(user, policy, "approved", note, self_approved=self_approved)
    _notify_policy_decision(user, existing, policy, "workspace.policy_approved")
    _record_policy_neutral_event(user, policy, "workspace.policy_published")
    policy_reading.request_reads_for_policy(policy, actor_id=user.id)
    return _map_policy(policy)


def reject_policy(
    user: AuthenticatedUser, workspace_id: str, policy_id: str, note: str, expected_version: int
) -> dict:
    _require_writer(user, workspace_id)
    _require_review(user, workspace_id)
    reason = note.strip()
    if not reason:
        raise HTTPException(
            status_code=422, detail="Explain why the policy is rejected so the author can fix it."
        )
    existing = _get_policy(user, workspace_id, policy_id)
    if existing["status"] != "pending":
        raise HTTPException(
            status_code=409, detail="Only policies waiting for approval can be rejected."
        )
    if existing["version"] != expected_version:
        raise HTTPException(status_code=409, detail=CONFLICT_DETAIL)
    record_note(reason)
    policy = _transition(
        user, existing, ["pending"], {"status": "rejected"}, expected_version=expected_version
    )
    _record_event(user, policy, "rejected", reason)
    _notify_policy_decision(user, existing, policy, "workspace.policy_rejected")
    return _map_policy(policy)


def _change_blocker(
    existing: dict | None, status: str | None, updated_at: datetime | None = None
) -> str | None:
    """Shared switch and delete rules. A null target status means delete."""
    if not existing:
        return "not_found"
    if updated_at is not None and datetime.fromisoformat(existing["updated_at"]) != updated_at:
        return "changed_since_read"
    if status is not None:
        if existing["status"] not in APPROVED_STATUSES:
            return "not_approved"
        if existing["status"] == status:
            return "unchanged"
    return None


def _switch_event(status: str) -> str:
    return "reactivated" if status == "active" else "deactivated"


def _require_policy_write(user: AuthenticatedUser, workspace_id: str) -> None:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, WRITE_POLICIES)


def bulk_change(user: AuthenticatedUser, workspace_id: str, payload: PolicyBulkInput) -> list[dict]:
    _require_policy_write(user, workspace_id)
    ids = [str(item.id) for item in payload.items]
    rows = {
        row["id"]: row for row in repository.get_bulk_policy_rows(user.supabase, workspace_id, ids)
    }
    target = {"activate": "active", "deactivate": "inactive", "delete": None}[payload.action]
    results = {}
    changes = []
    for item in payload.items:
        key = str(item.id)
        row = rows.get(key)
        result = _change_blocker(row, target, item.updated_at)
        if result is not None:
            results[key] = result
            continue
        assert row is not None
        activity = (
            _activity_entries({**row, "status": target}, payload.local_date)
            if target
            else ["removed"]
        )
        changes.append(
            {
                "id": key,
                "expected_status": row["status"],
                "expected_at": row["updated_at"],
                "check_revision": item.updated_at is not None,
                "target": target,
                "event": _switch_event(target) if target else None,
                "activity": activity[0] if activity else None,
            }
        )
    if changes:
        for outcome in repository.apply_policy_changes(
            get_admin_client(), workspace_id, user.id, user.name, changes
        ):
            results[outcome["id"]] = outcome["result"]
        failed_ids = [key for key in ids if results.get(key) == "failed"]
        if failed_ids:
            logger.warning("Bulk policy change failed for policy_ids=%s", failed_ids)
        if target == "active":
            changed_ids = [key for key in ids if results.get(key) == "changed"]
            if changed_ids:
                for key in changed_ids:
                    if key in rows:
                        _record_policy_neutral_event(
                            user,
                            {**rows[key], "workspace_id": workspace_id},
                            "workspace.policy_published",
                        )
                policy_reading.request_reads_for_policies(
                    workspace_id, changed_ids, actor_id=user.id
                )
        elif target == "inactive":
            for key in ids:
                if results.get(key) == "changed" and key in rows:
                    _record_policy_neutral_event(
                        user,
                        {**rows[key], "workspace_id": workspace_id},
                        "workspace.policy_deactivated",
                    )
    return [{"id": key, "result": results[key]} for key in ids]


def set_policy_status(
    user: AuthenticatedUser,
    workspace_id: str,
    policy_id: str,
    status: str,
    local_date: str | None = None,
) -> dict:
    _require_writer(user, workspace_id)
    existing = _get_policy(user, workspace_id, policy_id)
    result = _change_blocker(existing, status)
    if result == "not_approved":
        raise HTTPException(
            status_code=409, detail="Only approved policies can be turned on or off."
        )
    if result == "unchanged":
        return _map_policy(existing)
    policy = _transition(user, existing, [existing["status"]], {"status": status})
    for activity_type in _activity_entries(policy, local_date):
        _record_activity(user, policy, activity_type)
    _record_event(user, policy, _switch_event(status))
    if status == "active":
        _record_policy_neutral_event(user, policy, "workspace.policy_published")
        policy_reading.request_reads_for_policy(policy, actor_id=user.id)
    elif status == "inactive":
        _record_policy_neutral_event(user, policy, "workspace.policy_deactivated")
    return _map_policy(policy)


def delete_policy(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> None:
    _require_policy_write(user, workspace_id)
    existing = _get_policy(user, workspace_id, policy_id)
    if not repository.delete_policy_row(get_admin_client(), policy_id, workspace_id):
        raise HTTPException(
            status_code=404,
            detail="This policy could not be found. Refresh the page and try again.",
        )
    # The activity row keeps the removed policy's name; the history outlives the policy.
    _record_activity(user, existing, "removed")


def list_policy_history(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> list[dict]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    events = [
        {
            "id": row["id"],
            "workspaceId": row["workspace_id"],
            "policyId": row["policy_id"],
            "policyName": row["policy_name"],
            "policyVersion": row["policy_version"],
            "action": row["action"],
            "actorId": row.get("actor_id") or "",
            "actorName": row.get("actor_name") or "",
            "note": row.get("note") or "",
            "selfApproved": bool(row.get("self_approved")),
            "occurredAt": row["occurred_at"],
        }
        for row in repository.list_approval_event_rows(user.supabase, workspace_id, policy_id)
    ]
    return add_avatar_urls(get_admin_client(), events, id_key="actorId", out_key="actorAvatarUrl")


def list_policy_activity(user: AuthenticatedUser, workspace_id: str) -> list[dict]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    return [
        {
            "id": row["id"],
            "workspaceId": row["workspace_id"],
            "policyId": row["policy_id"],
            "policyName": row["policy_name"],
            "type": row["activity_type"],
            "occurredAt": row["occurred_at"],
        }
        for row in repository.list_activity_rows(user.supabase, workspace_id)
    ]


def list_policy_versions(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> list[dict]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    _get_policy(user, workspace_id, policy_id)
    return [
        _map_policy_version(row)
        for row in repository.list_policy_version_rows(user.supabase, workspace_id, policy_id)
    ]


def get_policy_version(
    user: AuthenticatedUser, workspace_id: str, policy_id: str, version: int
) -> dict:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    _get_policy(user, workspace_id, policy_id)
    row = repository.get_policy_version_row(user.supabase, workspace_id, policy_id, version)
    if not row:
        raise HTTPException(
            status_code=404,
            detail="This policy version could not be found. Refresh the page and try again.",
        )
    return _map_policy_version(row)


def _get_policy(user: AuthenticatedUser, workspace_id: str, policy_id: str) -> dict:
    policy = repository.get_policy_row(user.supabase, policy_id, workspace_id)
    if not policy:
        raise HTTPException(
            status_code=404,
            detail="This policy could not be found. Refresh the page and try again.",
        )
    return policy


def _transition(
    user: AuthenticatedUser,
    existing: dict,
    from_statuses: list[str],
    values: dict,
    expected_version: int | None = None,
    required_labels: list[str] | None = None,
) -> dict:
    version = existing["version"] if expected_version is None else expected_version
    policy = _write(
        lambda: repository.transition_policy_row(
            get_admin_client(),
            existing["id"],
            existing["workspace_id"],
            from_statuses,
            version,
            values,
            actor_id=user.id,
            actor_name=user.name,
            # A label save does not move the version, so a full save also checks the labels.
            expected_labels=existing.get("labels") or [],
            required_labels=required_labels,
        )
    )
    if not policy:
        raise HTTPException(status_code=409, detail=CONFLICT_DETAIL)
    return policy


def _save_labels_only(
    user: AuthenticatedUser,
    existing: dict,
    labels: list[str],
    expected_version: int,
    required_labels: list[str],
) -> dict:
    """The one change an approved policy keeps its approval through. The database writes the
    "labels changed" history line with it."""
    policy = _write(
        lambda: repository.update_policy_labels_row(
            get_admin_client(),
            existing["id"],
            existing["workspace_id"],
            expected_version,
            existing.get("labels") or [],
            labels,
            actor_id=user.id,
            actor_name=user.name,
            required_labels=required_labels,
        )
    )
    if not policy:
        raise HTTPException(status_code=409, detail=CONFLICT_DETAIL)
    return _map_policy(policy)


def _resolve_status(user: AuthenticatedUser, workspace_id: str, requested: str) -> str:
    """The workspace setting, not the client, decides what saving a non-draft does."""
    if requested == "draft":
        return "draft"
    return "pending" if repository.get_review_enabled(user.supabase, workspace_id) else "active"


def _write(operation: Callable[[], Any]) -> Any:
    try:
        return operation()
    except APIError as error:
        # The database refuses a submission if review was switched off while it was being saved.
        if error.message == REVIEW_OFF:
            raise HTTPException(status_code=409, detail=REVIEW_OFF) from error
        if error.message == APPROVE_AGAIN:
            raise HTTPException(status_code=409, detail=CONFLICT_DETAIL) from error
        if error.message == LABEL_GONE:
            raise _label_changed(error.details) from error
        raise


def _require_review(user: AuthenticatedUser, workspace_id: str) -> None:
    if not repository.get_review_enabled(user.supabase, workspace_id):
        raise HTTPException(status_code=409, detail=REVIEW_OFF)


def _require_writer(user: AuthenticatedUser, workspace_id: str) -> None:
    require_security_admin_or_owner(
        user.supabase,
        workspace_id,
        user.id,
        "Only a security admin or the owner can approve, reject, or turn policies on and off.",
    )


def _policy_event_data(user: AuthenticatedUser, policy: dict) -> dict[str, Any]:
    data: dict[str, Any] = {
        "policy_id": str(policy["id"]),
        "policy": " ".join(str(policy.get("name") or "").split()) or "Untitled policy",
    }
    name = " ".join((user.name or "").split())
    if name and "@" not in name:
        data["name"] = name
    return data


def _record_policy_neutral_event(
    user: AuthenticatedUser, policy: dict, event_type: str
) -> str | None:
    workspace_id = str(policy["workspace_id"])
    policy_id = str(policy["id"])
    stamp = str(policy.get("updated_at") or "")
    return notifications.record_event(
        event_type,
        workspace_id=workspace_id,
        subject_type="policy",
        subject_id=policy_id,
        actor_id=user.id,
        link=f"/{workspace_id}/policies/{policy_id}",
        data=_policy_event_data(user, policy),
        dedupe_key=f"{event_type}:{policy_id}:v{policy.get('version') or 1}:{stamp}",
    )


def _notify_policy_waiting(user: AuthenticatedUser, policy: dict) -> None:
    workspace_id = str(policy["workspace_id"])
    policy_id = str(policy["id"])
    submitted_at = str(policy.get("submitted_at") or policy.get("updated_at") or "")
    dedupe_key = f"policy-waiting:{policy_id}:v{policy.get('version') or 1}:{submitted_at}"
    data = _policy_event_data(user, policy)
    event_id = notifications.record_event(
        "workspace.policy_waiting_approval",
        workspace_id=workspace_id,
        subject_type="policy",
        subject_id=policy_id,
        actor_id=user.id,
        link=f"/{workspace_id}/policies/{policy_id}",
        data=data,
        dedupe_key=dedupe_key,
    )
    notifications.notify_workspace(
        workspace_id,
        "workspace.policy_waiting_approval",
        actor_id=user.id,
        data=data,
        dedupe_key=dedupe_key,
        event_id=event_id,
    )


def _notify_policy_changed(user: AuthenticatedUser, policy: dict) -> None:
    workspace_id = str(policy["workspace_id"])
    policy_id = str(policy["id"])
    data = _policy_event_data(user, policy)
    event_id = notifications.record_event(
        "workspace.policy_changed",
        workspace_id=workspace_id,
        subject_type="policy",
        subject_id=policy_id,
        actor_id=user.id,
        link=f"/{workspace_id}/policies/{policy_id}",
        data=data,
        cooldown_seconds=3600,
    )
    if not event_id:
        return
    notifications.notify_workspace(
        workspace_id,
        "workspace.policy_changed",
        actor_id=user.id,
        data=data,
        dedupe_key=f"policy-changed:{event_id}",
        event_id=event_id,
    )


def _notify_policy_decision(
    user: AuthenticatedUser, existing: dict, policy: dict, event_type: str
) -> None:
    workspace_id = str(policy["workspace_id"])
    policy_id = str(policy["id"])
    recipient_id = existing.get("submitted_by") or existing.get("owner_id")
    if not recipient_id or recipient_id == user.id:
        return
    try:
        membership = get_membership_row(get_admin_client(), workspace_id, str(recipient_id))
    except Exception:
        logger.exception("Policy decision membership check failed policy_id=%s", policy_id)
        return
    if not membership or membership.get("status") != "active":
        return
    stamp = str(policy.get("updated_at") or "")
    prefix = "policy-approved" if event_type == "workspace.policy_approved" else "policy-rejected"
    dedupe_key = f"{prefix}:{policy_id}:v{policy.get('version') or 1}:{stamp}"
    data = _policy_event_data(user, policy)
    event_id = notifications.record_event(
        event_type,
        workspace_id=workspace_id,
        subject_type="policy",
        subject_id=policy_id,
        actor_id=user.id,
        link=f"/{workspace_id}/policies/{policy_id}",
        data=data,
        dedupe_key=dedupe_key,
    )
    notifications.notify(
        str(recipient_id),
        event_type,
        data,
        workspace_id=workspace_id,
        actor_id=user.id,
        dedupe_key=dedupe_key,
        event_id=event_id,
    )


def _record_event(
    user: AuthenticatedUser, policy: dict, action: str, note: str = "", self_approved: bool = False
) -> None:
    repository.create_approval_event_row(
        get_admin_client(),
        {
            "workspace_id": policy["workspace_id"],
            "policy_id": policy["id"],
            "policy_name": policy["name"],
            "policy_version": policy["version"],
            "action": action,
            "actor_id": user.id,
            "actor_name": user.name,
            "note": note.strip(),
            "self_approved": self_approved,
        },
    )


def _activity_entries(policy: dict, local_date: str | None) -> list[str]:
    """The activity a change records, decided by the acting user's calendar date.

    "Scheduled" must match the badge the client renders (local date), not the server's UTC
    date: between 00:00 and 07:00 in Asia/Bangkok the UTC date is still yesterday.
    """
    if policy["status"] == "draft":
        return ["draft"]
    today = local_date or _utc_today()
    if (
        policy["status"] == "active"
        and policy.get("effective_from")
        and policy["effective_from"] > today
    ):
        return ["scheduled"]
    return []


def _record_activity(user: AuthenticatedUser, policy: dict, activity_type: str) -> None:
    """Write one activity entry for a change that has already succeeded durably.

    The entry feeds the activity chart, but is not part of the change: the client code this
    replaces deliberately did not let a failed entry block a change, and neither does the
    server. A failure is logged and swallowed, so the change's result — and its approval
    event — still reach the user.
    """
    try:
        repository.create_activity_row(
            get_admin_client(),
            policy["workspace_id"],
            user.id,
            policy["id"],
            policy["name"],
            activity_type,
        )
    except Exception:
        logger.exception(
            "Could not record policy activity policy_id=%s type=%s workspace_id=%s",
            policy["id"],
            activity_type,
            policy["workspace_id"],
        )


def _apply_label_changes(
    user: AuthenticatedUser,
    workspace_id: str,
    current: list[str],
    base: list[str],
    sent: list[str],
) -> tuple[list[str], list[str]]:
    """Apply what the editor changed (``base`` to ``sent``) to the labels the policy has now.

    A rename, merge or delete made while the editor was open therefore stays. Changing a label
    that no longer exists saves nothing: the person has to look at the labels again.

    Returns the labels to save, and the added ones the library has now.
    """
    base_keys = {label.lower() for label in base}
    sent_keys = {label.lower() for label in sent}
    removed = [label for label in base if label.lower() not in sent_keys]
    added = [label for label in sent if label.lower() not in base_keys]
    required = _require_existing_labels(user, workspace_id, [*removed, *added], added)
    removed_keys = {label.lower() for label in removed}
    merged = [label for label in current if label.lower() not in removed_keys]
    merged_keys = {label.lower() for label in merged}
    merged += [label for label in added if label.lower() not in merged_keys]
    if len(merged) > MAX_POLICY_LABELS:
        raise HTTPException(
            status_code=422, detail=f"A policy can have at most {MAX_POLICY_LABELS} labels."
        )
    return merged, required


def _require_existing_labels(
    user: AuthenticatedUser,
    workspace_id: str,
    must_exist: list[str],
    added: list[str],
    refused: Callable[[str], HTTPException] | None = None,
) -> list[str]:
    """Refuses the save when a name in ``must_exist`` is gone. A label exists while it is in the
    workspace's library or on any of its policies.

    Returns the names in ``added`` that are in the library, from the same read that accepted them."""
    if not must_exist and not added:
        return []
    rows = label_repository.list_label_rows(user.supabase, workspace_id)
    library = {row["name"].lower() for row in rows}
    missing = [label for label in must_exist if label.lower() not in library]
    if missing:
        in_use = {
            label.lower()
            for label in repository.list_policy_label_names(user.supabase, workspace_id)
        }
        for label in missing:
            if label.lower() not in in_use:
                raise (refused or _label_changed)(label)
    return [label for label in added if label.lower() in library]


def _label_changed(label: str) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "reason": "label_changed",
            "message": f"The label “{label}” was changed while you were editing. "
            "Check the labels, then save again.",
        },
    )


def _label_missing(label: str) -> HTTPException:
    """For a full list without ``baseLabels``: the caller has no loaded labels to compare with."""
    return HTTPException(
        status_code=409,
        detail={
            "reason": "label_changed",
            "message": f"The label “{label}” isn’t in this workspace. It may have been renamed, "
            "merged or deleted. Create it first, or choose another label.",
        },
    )


def _utc_today() -> str:
    """The server's UTC date: the fallback when a request carries no local date."""
    return datetime.now(UTC).date().isoformat()


def _material_values(values: dict) -> tuple:
    # Normalize empty values so "" and None don't count as edits.
    # Severity never reads as null: a row or payload without one is medium.
    def normalized(field: str):
        raw = values.get(field)
        if field == "severity":
            return raw or "medium"
        return raw or None

    return tuple(normalized(field) for field in MATERIAL_FIELDS)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _map_policy(row: dict) -> dict:
    # Kept lenient for existing client routes so unexpected DB values never turn into 500s.
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "name": row["name"],
        "description": row.get("description") or "",
        "labels": row.get("labels") or [],
        "status": row["status"],
        "severity": row.get("severity") or "medium",
        "effectiveFrom": row.get("effective_from"),
        "effectiveUntil": row.get("effective_until"),
        "ownerId": row.get("owner_id") or "",
        "createdBy": row.get("created_by") or "",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "version": row.get("version") or 1,
        "submittedBy": row.get("submitted_by"),
        "submittedAt": row.get("submitted_at"),
    }


def _map_policy_version(row: dict) -> dict:
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "policyId": row["policy_id"],
        "version": row["version"],
        "name": row["name"],
        "description": row.get("description") or "",
        "labels": row.get("labels") or [],
        "severity": row.get("severity") or "medium",
        "effectiveFrom": row.get("effective_from"),
        "effectiveUntil": row.get("effective_until"),
        "status": row["status"],
        "createdBy": row.get("created_by"),
        "createdByName": row.get("created_by_name") or "",
        "createdAt": row["created_at"],
    }
