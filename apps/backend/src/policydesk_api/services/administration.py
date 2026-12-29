import re
from threading import Lock
from time import monotonic
from typing import Annotated

import httpx
from fastapi import HTTPException
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import RateLimiter
from policydesk_api.repositories import administration as repository

BOUNDS = {
    "signInFailuresPerEmail": (3, 50),
    "signInFailuresPerAddress": (10, 300),
    "passwordChangeFailuresPerUser": (3, 50),
    "windowMinutes": (5, 60),
}


class RateLimitValues(BaseModel):
    model_config = ConfigDict(extra="forbid")

    signInFailuresPerEmail: Annotated[int, Field(strict=True, ge=3, le=50)] | None = None
    signInFailuresPerAddress: Annotated[int, Field(strict=True, ge=10, le=300)] | None = None
    passwordChangeFailuresPerUser: Annotated[int, Field(strict=True, ge=3, le=50)] | None = None
    windowMinutes: Annotated[int, Field(strict=True, ge=5, le=60)] | None = None


_lock = Lock()
_limits_lock = Lock()
_admin_writes = RateLimiter(60, 4096)
_transfer_attempts = RateLimiter(15 * 60, 4096)
_update_checks = RateLimiter(30, 4096)
_cached_limits: tuple[float, dict, dict] | None = None


def throttle(limiter: RateLimiter, key: str, limit: int) -> None:
    with _lock:
        wait = limiter.retry_after(key, limit)
        if wait is not None:
            raise HTTPException(429, "Try again later.", headers={"Retry-After": str(wait)})
        limiter.record(key)


def limit_write(user: AuthenticatedUser) -> None:
    throttle(_admin_writes, user.id, 30)


def limit_transfer(user: AuthenticatedUser) -> None:
    limit_write(user)
    throttle(_transfer_attempts, user.id, 5)


def limit_update_check(user: AuthenticatedUser) -> None:
    limit_write(user)
    throttle(_update_checks, user.id, 1)


def defaults() -> dict:
    settings = get_settings()
    return {
        "signInFailuresPerEmail": settings.sign_in_failures_per_email,
        "signInFailuresPerAddress": settings.sign_in_failures_per_address,
        "passwordChangeFailuresPerUser": settings.password_change_failures_per_user,
        "windowMinutes": settings.rate_limit_window_seconds // 60,
    }


def effective_limits() -> dict:
    global _cached_limits
    with _limits_lock:
        settings = get_settings()
        default = defaults()
        if _cached_limits and monotonic() < _cached_limits[0] and default == _cached_limits[1]:
            return _cached_limits[2]
        values = _cached_limits[2] if _cached_limits and default == _cached_limits[1] else {}
        if settings.supabase_url and settings.supabase_service_role_key:
            try:
                values = repository.rate_limits()["value"]
            except (APIError, httpx.HTTPError):
                # Auth remains usable if reading settings fails. Keep the last observed overrides.
                pass
        _cached_limits = monotonic() + 5, default, values
        return values


def render_limits(row: dict) -> dict:
    settings = get_settings()
    default = defaults()
    return {
        "values": default | row["value"],
        "defaults": default,
        "bounds": {key: {"min": low, "max": high} for key, (low, high) in BOUNDS.items()},
        "locked": {
            "setupCodeFailuresPerAddress": settings.setup_code_failures_per_address,
            "setupCodeFailuresTotal": settings.setup_code_failures_total,
        },
        "version": row["version"],
    }


def get_limits() -> dict:
    return render_limits(repository.rate_limits())


def change_limits(
    user: AuthenticatedUser, values: dict, version: int | None, note: str | None
) -> dict:
    global _cached_limits
    try:
        parsed = RateLimitValues.model_validate(values)
    except ValidationError as error:
        fields = {}
        for entry in error.errors():
            key = str(entry["loc"][0])
            if key in BOUNDS:
                low, high = BOUNDS[key]
                fields[key] = f"Enter a whole number from {low} to {high}."
            else:
                fields[key] = "Unknown rate limit."
        raise HTTPException(422, {"fields": fields}) from error
    for key in parsed.model_fields_set:
        if getattr(parsed, key) is None:
            low, high = BOUNDS[key]
            raise HTTPException(
                422, {"fields": {key: f"Enter a whole number from {low} to {high}."}}
            )
    result = repository.rpc(
        "change_platform_rate_limits",
        p_actor=user.id,
        p_name=user.name,
        p_values=parsed.model_dump(exclude_unset=True),
        p_version=version,
        p_note=note,
        p_reset=version is None,
    )
    _validate_result(result)
    with _limits_lock:
        _cached_limits = None
    return render_limits(result)


def transfer(user: AuthenticatedUser, action: str, *, transfer_id=None, email=None):
    result = repository.rpc(
        "platform_owner_transfer",
        p_actor=user.id,
        p_action=action,
        p_transfer=transfer_id,
        p_email=email,
    )
    _validate_result(result)
    if action == "accept":
        from policydesk_api.services import maintenance

        maintenance.invalidate_owner_cache()
    return result


def _validate_result(result: dict | None) -> None:
    if not result or "result" not in result:
        return
    status, message = {
        "forbidden": (403, "Only the Platform owner can do this."),
        "conflict": (409, "The setting changed or a transfer is already pending."),
        "unknown_email": (422, "No Zentra account uses that email."),
        "own_email": (422, "Enter another account’s email."),
        "missing": (404, "Transfer not found."),
        "gone": (410, "This ownership offer is no longer available."),
    }[result["result"]]
    raise HTTPException(status, message)


AUDIT_SUMMARIES = {
    "owner.requested": "Requested an ownership transfer.",
    "owner.accepted": "Accepted platform ownership.",
    "owner.declined": "Declined platform ownership.",
    "owner.cancelled": "Cancelled an ownership transfer.",
    "owner.expired": "An ownership offer expired.",
    "limits.changed": "Changed the rate limits.",
    "limits.reset": "Reset the rate limits to defaults.",
    "github.connected": "Connected a GitHub App.",
    "github.replaced": "Replaced the GitHub App.",
    "update.requested": "Requested an application update.",
    "update.checked": "Checked for application updates.",
    "update.cancelled": "Cancelled a pending application update.",
    "update.succeeded": "Updated Zentra to a new version.",
    "update.failed": "An application update failed.",
    "maintenance.enabled": "turned on maintenance mode",
    "maintenance.disabled": "turned off maintenance mode",
    "maintenance.updated": "changed the maintenance message",
    "email.service_created": "Added an email service.",
    "email.service_updated": "Changed an email service.",
    "email.service_deleted": "Deleted an email service.",
    "email.activated": "Switched the email service in use.",
    "email.turned_off": "Turned email off.",
    "email.test_sent": "Sent a test email.",
    "email.test_failed": "A test email could not be sent.",
    "accounts.reset_link_used": "set a new password with a reset link.",
    "accounts.reset_link_refused": "used a reset link, but the new password was refused.",
    "accounts.reset_outcome_unknown": "used a reset link. The new password may not be saved.",
    "announcement.created": "Posted an announcement.",
    "announcement.edited": "Edited an announcement.",
    "announcement.ended": "Ended an announcement.",
    "announcement.deleted": "Deleted an announcement.",
}


_VERSION_TEXT = re.compile(r"^v?(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})\.(?:0|[1-9]\d{0,14})$")


def _clean_version(value: object) -> str | None:
    if isinstance(value, str) and _VERSION_TEXT.fullmatch(value):
        return value.removeprefix("v")
    return None


def _audit_summary(row: dict) -> str:
    action = row.get("action")
    if action in ("flag.enabled", "flag.disabled"):
        from policydesk_api.services.feature_flags import flag_display_name

        after = row.get("after") if isinstance(row.get("after"), dict) else {}
        label = flag_display_name(after.get("key")) or "a feature flag"
        verb = "turned on" if action == "flag.enabled" else "turned off"
        return f"{verb} {label}"
    if action == "accounts.reset_link_made":
        after = row.get("after") if isinstance(row.get("after"), dict) else {}
        return f"made a reset link for {after.get('email') or 'an account'}"
    if action in ("update.succeeded", "update.failed", "update.cancelled"):
        raw_after = row.get("after")
        after = raw_after if isinstance(raw_after, dict) else {}
        target = _clean_version(after.get("version"))
        previous = _clean_version(after.get("from"))
        if action == "update.succeeded" and target and previous:
            return f"Updated Zentra from {previous} to {target}."
        if action == "update.failed" and target and previous:
            outcome = "went back to" if after.get("rolledBack") else "stayed on"
            return f"The update to {target} failed. Zentra {outcome} {previous}."
        if action == "update.cancelled" and target:
            return f"Cancelled the update to {target}."
    return AUDIT_SUMMARIES.get(str(action), "Changed a platform setting.")


def audit(area: str, limit: int, before: int | None) -> dict:
    rows = repository.audit_rows(area, limit, before)
    return {
        "items": [
            {
                "id": row["id"],
                "at": row["at"],
                "actorName": row["actor_name"],
                "summary": _audit_summary(row),
                "note": row["note"],
            }
            for row in rows[:limit]
        ],
        "nextBefore": rows[limit - 1]["id"] if len(rows) > limit else None,
    }
