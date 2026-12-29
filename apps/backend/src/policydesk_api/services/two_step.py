"""KAN-163 two-step sign-in (TOTP, backup codes) and 24-hour assisted recovery service."""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
from fastapi import HTTPException
from postgrest.exceptions import APIError
from starlette.concurrency import run_in_threadpool

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings, parse_app_origin
from policydesk_api.core.errors import CodedError
from policydesk_api.core.rate_limit import get_sign_in_limiter, too_many_attempts
from policydesk_api.repositories import email_services as email_repo
from policydesk_api.repositories import two_step as repo
from policydesk_api.services import (
    account_passwords as passwords,
)
from policydesk_api.services import (
    device_sessions as sessions,
)
from policydesk_api.services import (
    email_services,
    feature_flags,
    notifications,
    totp,
)

logger = logging.getLogger("policydesk.api.two_step")

ENROLLMENT_TTL_SECONDS = 10 * 60
PENDING_SIGN_IN_TTL_SECONDS = 5 * 60
CONFIRMATION_TTL_SECONDS = 5 * 60
PENDING_MAX_ATTEMPTS = 5

ACCOUNT_MFA_LIMIT = 10
ACCOUNT_MFA_WINDOW_SECONDS = 15 * 60
SOURCE_MFA_LIMIT = 30
SOURCE_MFA_WINDOW_SECONDS = 15 * 60
HELP_SOURCE_LIMIT = 5
HELP_SOURCE_WINDOW_SECONDS = 15 * 60

HELP_MESSAGE = (
    "Contact your Zentra platform owner through your usual work channel. "
    "Give them this reference. Keep your password private."
)


def _utc_iso(delta_seconds: int = 0) -> str:
    return (datetime.now(UTC) + timedelta(seconds=delta_seconds)).isoformat()


def _rate_limit(key: str, window_seconds: int, max_attempts: int) -> None:
    result = repo.check_rate_limit(key, window_seconds, max_attempts)
    if not result.get("allowed", False):
        retry_after = max(1, int(result.get("retryAfter", 60)))
        raise CodedError(
            429,
            "rate_limited",
            "Too many attempts. Try again later.",
            retry_after=retry_after,
        )


def _clear_rate_limit(key: str) -> None:
    try:
        repo.clear_rate_limit(key)
    except Exception:
        logger.warning("Could not clear MFA rate limit bucket")


async def _discard_upstream_tokens(tokens: dict[str, Any]) -> None:
    """Best-effort revocation of an upstream Supabase Auth session."""
    access_token = tokens.get("access_token")
    if not access_token:
        return
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_anon_key:
        return
    try:
        async with httpx.AsyncClient(
            base_url=f"{settings.supabase_url}/auth/v1", timeout=15
        ) as client:
            await client.post(
                "logout?scope=local",
                headers={
                    "apikey": settings.supabase_anon_key,
                    "Authorization": f"Bearer {access_token}",
                },
            )
    except httpx.RequestError:
        logger.warning("Could not revoke pending MFA upstream session")


def _verify_user_totp(user_id: str, code: str, state: dict[str, Any]) -> int | None:
    ciphertext = state.get("secretCiphertext")
    if not state.get("enrolled") or not ciphertext:
        return None
    secret = totp.decrypt_secret(ciphertext)
    last_used = state.get("lastUsedStep")
    return totp.verify_code(
        secret,
        code,
        last_used_step=int(last_used) if last_used is not None else None,
    )


def _verify_user_backup_code(user_id: str, code: str) -> tuple[bool, int | None]:
    """Verify a one-time backup code in constant time and consume it atomically."""
    candidates = repo.list_unused_backup_codes(user_id)
    matched_id: str | None = None
    # Check every unused code so match position does not leak via timing.
    for row in candidates:
        code_id = str(row["id"])
        stored_hash = str(row["code_hash"])
        if totp.verify_backup_code(code, stored_hash) and matched_id is None:
            matched_id = code_id
    if matched_id is None:
        return False, None
    consumed = repo.consume_backup_code(user_id, matched_id)
    if consumed.get("result") != "ok":
        return False, None
    remaining = consumed.get("remaining")
    return True, int(remaining) if remaining is not None else None


def _verify_proof_with_revision(
    user_id: str,
    code: str,
    *,
    method: str = "totp",
    source: str | None = None,
    consume_totp_step: bool = True,
) -> tuple[dict[str, Any], int | None]:
    """Rate-limited, replay-protected verification returning (public_payload, factor_revision)."""
    account_bucket = f"mfa:user:{user_id}"
    _rate_limit(account_bucket, ACCOUNT_MFA_WINDOW_SECONDS, ACCOUNT_MFA_LIMIT)
    if source:
        _rate_limit(
            f"mfa:src:{totp.digest_token(source)}", SOURCE_MFA_WINDOW_SECONDS, SOURCE_MFA_LIMIT
        )

    state = repo.get_verification_state(user_id)
    if not state.get("enrolled"):
        raise CodedError(422, "mfa_code_invalid", "Invalid verification code.")
    raw_rev = state.get("revision")
    state_revision = int(raw_rev) if raw_rev is not None else None

    if method == "totp":
        matched_step = _verify_user_totp(user_id, code, state)
        if matched_step is None:
            raise CodedError(422, "mfa_code_invalid", "Invalid verification code.")
        if consume_totp_step:
            recorded = repo.record_totp_step(
                user_id, matched_step, expected_revision=state_revision
            )
            record_result = recorded.get("result")
            if record_result == "revision_conflict":
                raise CodedError(
                    409,
                    "revision_conflict",
                    "Two-step sign-in settings changed. Verify again and retry.",
                )
            if record_result != "ok":
                raise CodedError(422, "mfa_code_invalid", "Invalid verification code.")
            rec_rev = recorded.get("revision")
            if (
                state_revision is not None
                and rec_rev is not None
                and int(rec_rev) != state_revision
            ):
                raise CodedError(
                    409,
                    "revision_conflict",
                    "Two-step sign-in settings changed. Verify again and retry.",
                )
        _clear_rate_limit(account_bucket)
        return {"verified": True, "method": "totp"}, state_revision

    if method == "backup_code":
        ok, remaining = _verify_user_backup_code(user_id, code)
        if not ok:
            raise CodedError(422, "mfa_code_invalid", "Invalid verification code.")
        _clear_rate_limit(account_bucket)
        return {
            "verified": True,
            "method": "backup_code",
            "remainingBackupCodes": remaining,
        }, state_revision

    raise CodedError(422, "validation_error", "Unsupported verification method.")


def verify_proof(
    user_id: str,
    code: str,
    *,
    method: str = "totp",
    source: str | None = None,
    consume_totp_step: bool = True,
) -> dict[str, Any]:
    """Rate-limited, replay-protected TOTP or backup code verification."""
    payload, _revision = _verify_proof_with_revision(
        user_id,
        code,
        method=method,
        source=source,
        consume_totp_step=consume_totp_step,
    )
    return payload


def _require_totp_or_confirmation(
    user: AuthenticatedUser,
    *,
    action: str,
    code: str | None,
    confirmation_token: str | None,
    source: str | None = None,
) -> int | None:
    """Return the verified factor revision bound to the proof or confirmation token."""
    if confirmation_token:
        consumed = repo.consume_confirmation(totp.digest_token(confirmation_token), user.id, action)
        if consumed.get("result") == "ok":
            rev = consumed.get("targetRevision")
            return int(rev) if rev is not None else None
        raise CodedError(403, "proof_required", "Confirm this action again to continue.")
    if code:
        _payload, rev = _verify_proof_with_revision(user.id, code, method="totp", source=source)
        return rev
    raise CodedError(403, "proof_required", "Enter your authenticator code to continue.")


# ---------------------------------------------------------------------------
# Status, enrollment, confirmation, backup codes, disable
# ---------------------------------------------------------------------------


def get_status(user_id: str) -> dict[str, Any]:
    return repo.get_status(user_id)


def sign_in_gate(user_id: str) -> dict[str, Any]:
    """Return MFA status for sign-in, failing closed on errors or malformed responses."""
    try:
        status = repo.get_status(user_id)
    except (APIError, httpx.HTTPError, RuntimeError) as exc:
        raise sessions.unavailable() from exc
    if (
        not isinstance(status, dict)
        or not isinstance(status.get("enrolled"), bool)
        or not isinstance(status.get("mustReEnroll"), bool)
    ):
        raise sessions.unavailable()
    return status


def enforce_platform_mfa(user_id: str) -> None:
    """Block unenrolled admins subject to requireTwoStepForAdmins or mandatory re-enrollment."""
    try:
        result = repo.check_access(user_id, None)
    except (APIError, httpx.HTTPError, RuntimeError) as exc:
        raise sessions.unavailable() from exc
    if not isinstance(result, dict) or not isinstance(result.get("allowed"), bool):
        raise sessions.unavailable()
    if result["allowed"] is False:
        raise CodedError(
            403,
            "mfa_enrollment_required",
            "Turn on two-step sign-in to continue.",
        )


def enforce_workspace_mfa(user_id: str, workspace_id: str) -> None:
    """Block unenrolled users from protected workspace operations when MFA is required."""
    try:
        result = repo.check_access(user_id, workspace_id)
    except (APIError, httpx.HTTPError, RuntimeError) as exc:
        raise sessions.unavailable() from exc
    if not isinstance(result, dict) or not isinstance(result.get("allowed"), bool):
        raise sessions.unavailable()
    if result["allowed"] is False:
        raise CodedError(
            403,
            "mfa_enrollment_required",
            "Turn on two-step sign-in to access this workspace.",
        )


def create_pending_sign_in(
    *, user_id: str, session_id: str, purpose: str, upstream_tokens: dict[str, Any]
) -> tuple[str, str]:
    token, digest = totp.new_opaque_token()
    expires_at = _utc_iso(PENDING_SIGN_IN_TTL_SECONDS)
    ciphertext = totp.encrypt_pending_tokens(upstream_tokens)
    repo.create_pending_sign_in(
        digest=digest,
        user_id=user_id,
        session_id=session_id,
        purpose=purpose,
        tokens_ciphertext=ciphertext,
        expires_at=expires_at,
        max_attempts=PENDING_MAX_ATTEMPTS,
    )
    return token, expires_at


async def _verify_current_password_limited(user_id: str, current_password: str) -> None:
    """Check current password under the same per-user failure budget as /auth/me/password.

    Limiter check and reservation happen on the event loop so concurrent requests cannot
    both pass retry_after with one attempt left before either calls record.
    """
    from policydesk_api.services.administration import effective_limits

    settings = get_settings()
    overrides = await run_in_threadpool(effective_limits)
    limiter = get_sign_in_limiter()
    window = overrides.get("windowMinutes")
    limiter.set_window(window * 60 if window is not None else settings.rate_limit_window_seconds)
    key = f"user:{user_id}"
    limit = overrides.get(
        "passwordChangeFailuresPerUser", settings.password_change_failures_per_user
    )
    wait = limiter.retry_after(key, limit)
    if wait is not None:
        raise too_many_attempts(wait)
    stamp = limiter.record(key)
    try:
        matches = await run_in_threadpool(
            passwords.current_password_matches, user_id, current_password
        )
        if matches is False:
            raise CodedError(400, "current_password_incorrect", "Current password is incorrect.")
        if matches is None:
            raise CodedError(503, "temporarily_unavailable", "Password check is unavailable.")
    except CodedError as error:
        if error.code != "current_password_incorrect":
            limiter.release(key, stamp)
        raise
    except BaseException:
        limiter.release(key, stamp)
        raise
    limiter.clear(key)


def _issue_action_confirmation_sync(
    user: AuthenticatedUser,
    *,
    action: str,
    code: str | None,
    method: str,
    source: str | None = None,
) -> dict[str, Any]:
    status = repo.get_status(user.id)
    enrolled = bool(status.get("enrolled"))
    if action in ("backup_codes", "disable", "replace") and not enrolled:
        raise CodedError(409, "mfa_setup_incomplete", "Set up two-step sign-in first.")
    if enrolled:
        if not code:
            raise CodedError(403, "proof_required", "Enter your authenticator code to continue.")
        if action in ("backup_codes", "disable") and method != "totp":
            raise CodedError(403, "proof_required", "Enter a code from your authenticator app.")
        verify_proof(user.id, code, method=method, source=source)

    token, digest = totp.new_opaque_token()
    expires_at = _utc_iso(CONFIRMATION_TTL_SECONDS)
    repo.create_confirmation(
        digest=digest,
        user_id=user.id,
        session_id=user.session_id or None,
        action=action,
        expires_at=expires_at,
        target_revision=int(status.get("revision", 1)),
    )
    return {"confirmationToken": token, "expiresAt": expires_at}


async def create_action_confirmation(
    user: AuthenticatedUser,
    *,
    action: str,
    current_password: str,
    code: str | None,
    method: str,
    source: str | None = None,
) -> dict[str, Any]:
    await _verify_current_password_limited(user.id, current_password)
    return await run_in_threadpool(
        _issue_action_confirmation_sync,
        user,
        action=action,
        code=code,
        method=method,
        source=source,
    )


def start_enrollment(
    user_id: str,
    email: str,
    *,
    confirmation_token: str | None = None,
    from_re_enroll: bool = False,
) -> dict[str, Any]:
    totp.require_https()
    status = repo.get_status(user_id)
    enrolled = bool(status.get("enrolled"))
    must_re_enroll = bool(status.get("mustReEnroll"))
    required_by_platform = bool(status.get("requiredByPlatform"))

    # First-time voluntary setup MUST obey the live platform setup switch even when
    # a confirmation token is supplied. Recovery/mandatory enrollment and replacement
    # of an existing factor remain available while new setup is closed.
    if not enrolled and not must_re_enroll and not required_by_platform:
        if not feature_flags.is_two_step_setup_allowed():
            raise CodedError(409, "setup_closed", "New two-step sign-in setup is closed.")

    if confirmation_token:
        expected_action = "replace" if enrolled else "enroll"
        consumed = repo.consume_confirmation(
            totp.digest_token(confirmation_token), user_id, expected_action
        )
        if consumed.get("result") != "ok":
            raise CodedError(403, "proof_required", "Confirm this action again to continue.")
    elif not from_re_enroll and enrolled:
        raise CodedError(
            403, "proof_required", "Confirm your identity to replace your authenticator."
        )

    secret = totp.generate_secret()
    ciphertext = totp.encrypt_secret(secret)
    enrollment_id = str(uuid4())
    expires_at = _utc_iso(ENROLLMENT_TTL_SECONDS)
    result = repo.start_enrollment(
        user_id,
        ciphertext,
        enrollment_id,
        expires_at,
        expected_revision=int(status.get("revision", 1)),
        expected_enrolled=enrolled,
    )
    if result.get("result") == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "Two-step sign-in settings changed. Reload and try again.",
        )
    if result.get("result") != "ok":
        raise CodedError(409, "account_unavailable", "Two-step sign-in setup is unavailable.")

    return {
        "enrollmentId": enrollment_id,
        "secret": secret,
        "otpauthUri": totp.provisioning_uri(secret, email, issuer="Zentra"),
        "expiresAt": expires_at,
    }


def confirm_enrollment(
    user_id: str,
    enrollment_id: str,
    code: str,
    *,
    source: str | None = None,
    pending_digest: str | None = None,
) -> dict[str, Any]:
    account_bucket = f"mfa:user:{user_id}"
    _rate_limit(account_bucket, ACCOUNT_MFA_WINDOW_SECONDS, ACCOUNT_MFA_LIMIT)
    if source:
        _rate_limit(
            f"mfa:src:{totp.digest_token(source)}", SOURCE_MFA_WINDOW_SECONDS, SOURCE_MFA_LIMIT
        )

    pending = repo.get_pending_enrollment(user_id, enrollment_id)
    result_kind = pending.get("result")
    if result_kind == "not_found":
        raise CodedError(404, "enrollment_not_found", "This setup session was not found.")
    if result_kind == "expired":
        raise CodedError(404, "enrollment_expired", "This setup session expired. Start again.")

    secret = totp.decrypt_secret(pending["pendingSecretCiphertext"])
    # Replay protection is scoped to the same secret: a new pending secret initializes
    # last_used_step from its own verified code, and single-use is guaranteed by clearing
    # pending_enrollment_id atomically inside mfa_confirm_enrollment.
    matched_step = totp.verify_code(secret, code)
    if matched_step is None:
        raise CodedError(422, "mfa_code_invalid", "Invalid verification code.")

    backup_codes = totp.generate_backup_codes(totp.BACKUP_CODE_COUNT)
    backup_hashes = [totp.hash_backup_code(item) for item in backup_codes]
    confirm_kwargs: dict[str, Any] = {}
    if pending_digest is not None:
        confirm_kwargs["pending_digest"] = pending_digest
    saved = repo.confirm_enrollment(
        user_id,
        enrollment_id,
        matched_step,
        backup_hashes,
        str(uuid4()),
        **confirm_kwargs,
    )
    outcome = saved.get("result")
    if outcome != "ok":
        if outcome == "replayed":
            raise CodedError(422, "mfa_code_invalid", "Invalid verification code.")
        if outcome in ("pending_invalid", "already_enrolled"):
            raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")
        raise CodedError(404, "enrollment_expired", "This setup session expired. Start again.")

    _clear_rate_limit(account_bucket)
    notifications.notify(user_id, "account.mfa_enabled", {})
    return {
        "enabled": True,
        "backupCodes": backup_codes,
        "backupCodesRemaining": len(backup_codes),
        "revision": saved.get("revision"),
    }


def regenerate_backup_codes(
    user: AuthenticatedUser,
    *,
    code: str | None = None,
    confirmation_token: str | None = None,
    source: str | None = None,
) -> dict[str, Any]:
    expected_revision = _require_totp_or_confirmation(
        user,
        action="backup_codes",
        code=code,
        confirmation_token=confirmation_token,
        source=source,
    )
    backup_codes = totp.generate_backup_codes(totp.BACKUP_CODE_COUNT)
    backup_hashes = [totp.hash_backup_code(item) for item in backup_codes]
    saved = repo.replace_backup_codes(
        user.id, backup_hashes, str(uuid4()), expected_revision=expected_revision
    )
    outcome = saved.get("result")
    if outcome == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "Two-step sign-in settings changed. Verify again and retry.",
        )
    if outcome != "ok":
        raise CodedError(409, "mfa_setup_incomplete", "Set up two-step sign-in first.")
    return {
        "backupCodes": backup_codes,
        "backupCodesRemaining": len(backup_codes),
    }


def disable_mfa(
    user: AuthenticatedUser,
    *,
    code: str | None = None,
    confirmation_token: str | None = None,
    source: str | None = None,
) -> None:
    expected_revision = _require_totp_or_confirmation(
        user,
        action="disable",
        code=code,
        confirmation_token=confirmation_token,
        source=source,
    )
    result = repo.disable_mfa(user.id, expected_revision=expected_revision)
    outcome = result.get("result")
    if outcome == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "Two-step sign-in settings changed. Verify again and retry.",
        )
    if outcome == "required_by_workspace":
        raise CodedError(
            409,
            "mfa_required_by_workspace",
            "Two-step sign-in is required by one of your workspaces.",
        )
    if outcome == "required_by_platform":
        raise CodedError(
            409,
            "mfa_required_by_platform",
            "Two-step sign-in is required for your role on this installation.",
        )
    if outcome == "not_enrolled":
        raise CodedError(409, "mfa_setup_incomplete", "Two-step sign-in is not turned on.")
    notifications.notify(user.id, "account.mfa_disabled", {})


# ---------------------------------------------------------------------------
# Pending sign-in verification & mandatory re-enrollment
# ---------------------------------------------------------------------------


def _verify_pending_sign_in_sync(
    pending_token: str,
    code: str,
    *,
    method: str = "totp",
    source: str | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Run synchronous DB and scrypt checks off the event loop.

    Returns (verified_tokens, None) on success, or (None, exhausted_tokens) when attempts
    are exhausted so the caller can revoke the upstream session asynchronously.
    """
    digest = totp.digest_token(pending_token)
    pending = repo.get_pending_sign_in(digest)
    if pending.get("result") != "ok" or pending.get("purpose") != "mfa_verify":
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")

    user_id = str(pending["userId"])
    tokens = totp.decrypt_pending_tokens(pending["tokensCiphertext"])
    try:
        verify_proof(user_id, code, method=method, source=source)
    except CodedError as error:
        if error.code == "mfa_code_invalid":
            failed = repo.fail_pending_sign_in(digest)
            if failed.get("exhausted"):
                return None, tokens
        raise

    consumed = repo.consume_pending_sign_in(digest)
    if consumed.get("result") != "ok":
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")
    return tokens, None


async def verify_pending_sign_in(
    pending_token: str,
    code: str,
    *,
    method: str = "totp",
    source: str | None = None,
) -> dict[str, Any]:
    tokens, exhausted_tokens = await run_in_threadpool(
        _verify_pending_sign_in_sync,
        pending_token,
        code,
        method=method,
        source=source,
    )
    if exhausted_tokens is not None:
        await _discard_upstream_tokens(exhausted_tokens)
        raise CodedError(401, "mfa_pending_invalid", "Too many wrong codes. Sign in again.")
    assert tokens is not None
    return tokens


async def cancel_pending_sign_in(pending_token: str) -> None:
    digest = totp.digest_token(pending_token)
    cancelled = await run_in_threadpool(repo.cancel_pending_sign_in, digest)
    ciphertext = cancelled.get("tokensCiphertext")
    if ciphertext:
        try:
            tokens = totp.decrypt_pending_tokens(ciphertext)
            await _discard_upstream_tokens(tokens)
        except CodedError:
            pass


def start_pending_re_enrollment(pending_token: str) -> dict[str, Any]:
    digest = totp.digest_token(pending_token)
    pending = repo.get_pending_sign_in(digest)
    if pending.get("result") != "ok" or pending.get("purpose") != "mfa_re_enroll":
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")
    user_id = str(pending["userId"])
    status = repo.get_status(user_id)
    if not (
        status.get("mustReEnroll")
        or (not status.get("enrolled") and status.get("requiredByPlatform"))
    ):
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")
    tokens = totp.decrypt_pending_tokens(pending["tokensCiphertext"])
    email = str((tokens.get("user") or {}).get("email") or "")
    return start_enrollment(user_id, email, from_re_enroll=True)


def confirm_pending_re_enrollment(
    pending_token: str,
    enrollment_id: str,
    code: str,
    *,
    source: str | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    digest = totp.digest_token(pending_token)
    pending = repo.get_pending_sign_in(digest)
    if pending.get("result") != "ok" or pending.get("purpose") != "mfa_re_enroll":
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")
    user_id = str(pending["userId"])
    tokens = totp.decrypt_pending_tokens(pending["tokensCiphertext"])
    confirmed = confirm_enrollment(
        user_id,
        enrollment_id,
        code,
        source=source,
        pending_digest=digest,
    )
    return tokens, confirmed


# ---------------------------------------------------------------------------
# Public help intake & workspace policy
# ---------------------------------------------------------------------------


def submit_help_request(source: str) -> dict[str, Any]:
    """Always returns the same message shape and a random non-authorizing reference."""
    _rate_limit(
        f"mfa:help:{totp.digest_token(source)}",
        HELP_SOURCE_WINDOW_SECONDS,
        HELP_SOURCE_LIMIT,
    )
    settings = get_settings()
    return {
        "reference": totp.new_reference_code(),
        "message": HELP_MESSAGE,
        "supportContact": settings.support_contact or None,
    }


def set_workspace_requirement(
    user: AuthenticatedUser, workspace_id: str, required: bool
) -> dict[str, Any]:
    result = repo.set_workspace_requirement(user.id, workspace_id, required)
    outcome = result.get("result")
    if outcome == "forbidden":
        raise HTTPException(403, "Only an active workspace Owner can change this setting.")
    if outcome == "owner_mfa_required":
        raise CodedError(
            403,
            "proof_required",
            "Turn on two-step sign-in on your own account before changing this setting.",
        )
    if outcome == "setup_closed":
        raise CodedError(409, "setup_closed", "New two-step sign-in setup is closed.")
    if outcome == "not_found":
        raise HTTPException(404, "Workspace not found.")
    return {"workspaceId": workspace_id, "requireMfa": bool(result.get("requireMfa", required))}


# ---------------------------------------------------------------------------
# 24-hour Assisted Recovery
# ---------------------------------------------------------------------------


def _queue_recovery_email(*, to_email: str, cancel_token: str, user_id: str) -> str:
    """Queue a cancellation-only veto email when SMTP is connected; never raises."""
    try:
        mail = email_services.overview()
        if mail.get("emailLinkState") != "available":
            return "email_unavailable"
        active_id = mail.get("activeServiceId")
        services = mail.get("services") or []
        active = next((svc for svc in services if svc.get("id") == active_id), None)
        if not active:
            return "email_unavailable"
        origin = parse_app_origin(get_settings().app_base_url, schemes=("https",))
        payload = {"to": to_email, "origin": origin, "cancelToken": cancel_token}
        settings = get_settings()
        queued = email_repo.rpc(
            "queue_email",
            p_purpose="mfa_recovery",
            p_service=active["id"],
            p_revision=active["revision"],
            p_generation=mail["generation"],
            p_payload=email_services.encrypt_payload(payload),
            p_requested_by=user_id,
            p_expires_at=_utc_iso(24 * 60 * 60),
            p_max_attempts=5,
            p_daily_limit=settings.email_daily_limit,
            p_queue_limit=settings.email_queue_limit,
        )
        if isinstance(queued, dict) and queued.get("id"):
            return "queued"
        if isinstance(queued, dict) and queued.get("result") in ("daily_limit", "queue_full"):
            return "rate_limited"
        return "email_failed"
    except Exception:
        logger.warning("Could not queue assisted recovery email notice")
        return "email_failed"


def lookup_recovery_target(
    owner: AuthenticatedUser, email: str, totp_code: str | None = None
) -> dict[str, Any]:
    totp.require_https()
    _rate_limit(f"mfa:lookup:{owner.id}", ACCOUNT_MFA_WINDOW_SECONDS, ACCOUNT_MFA_LIMIT)
    owner_status = repo.get_status(owner.id)
    if owner_status.get("enrolled"):
        if not totp_code:
            raise CodedError(403, "proof_required", "Enter your authenticator code to continue.")
        verify_proof(owner.id, totp_code, method="totp")

    result = repo.lookup_recovery_target(owner.id, email)
    outcome = result.get("result")
    if outcome == "forbidden":
        raise HTTPException(403, "Only the Platform owner can do this.")
    if outcome == "not_found":
        raise CodedError(404, "account_unavailable", "No matching account was found.")
    if outcome == "ambiguous":
        raise CodedError(409, "ambiguous_account", "Multiple matching accounts found.")
    if outcome == "self_recovery_requires_server":
        raise CodedError(
            403,
            "self_recovery_requires_server",
            "Use the server recovery command to recover the Platform owner account.",
        )

    target = result["target"]
    confirmation_token, confirmation_digest = totp.new_opaque_token()
    expires_at = _utc_iso(CONFIRMATION_TTL_SECONDS)
    repo.create_confirmation(
        digest=confirmation_digest,
        user_id=owner.id,
        session_id=owner.session_id or None,
        action="recovery_schedule",
        expires_at=expires_at,
        target_user_id=str(target["id"]),
        target_revision=int(target.get("revision", 1)),
    )
    return {
        "target": target,
        "activeCase": result.get("activeCase"),
        "confirmationToken": confirmation_token,
        "expiresAt": expires_at,
    }


def initiate_recovery(
    owner: AuthenticatedUser,
    *,
    target_user_id: str,
    confirmation_token: str,
    verification_method: str,
    reason: str,
) -> dict[str, Any]:
    totp.require_https()
    if target_user_id == owner.id:
        raise CodedError(
            403,
            "self_recovery_requires_server",
            "Use the server recovery command to recover the Platform owner account.",
        )
    reference_code = totp.new_reference_code()
    cancel_token, cancel_digest = totp.new_opaque_token()
    result = repo.create_recovery_request(
        actor_id=owner.id,
        actor_name=owner.name,
        target_user_id=target_user_id,
        verification_method=verification_method,
        reason=reason,
        reference_code=reference_code,
        cancel_token_digest=cancel_digest,
        confirmation_digest=totp.digest_token(confirmation_token),
        session_id=owner.session_id or None,
    )
    outcome = result.get("result")
    if outcome == "forbidden":
        raise HTTPException(403, "Only the Platform owner can do this.")
    if outcome == "proof_required":
        raise CodedError(
            403,
            "proof_required",
            "Verify your identity with account lookup before scheduling recovery.",
        )
    if outcome == "self_recovery_requires_server":
        raise CodedError(
            403,
            "self_recovery_requires_server",
            "Use the server recovery command to recover the Platform owner account.",
        )
    if outcome == "not_found":
        raise CodedError(404, "account_unavailable", "Account not found.")
    if outcome == "account_deleting":
        raise CodedError(409, "account_deleting", "This account is being deleted.")
    if outcome == "recovery_in_progress":
        raise CodedError(
            409,
            "recovery_in_progress",
            "A two-step sign-in reset is already scheduled for this account.",
        )

    completes_at = str(result["completesAt"])
    bell_sent = notifications.notify(
        target_user_id,
        "account.mfa_recovery_scheduled",
        {"when": completes_at},
        dedupe_key=f"mfa-recovery-scheduled:{result['id']}",
    )
    email_status = "email_unavailable"
    target_email = result.get("targetEmail")
    if target_email:
        email_status = _queue_recovery_email(
            to_email=str(target_email), cancel_token=cancel_token, user_id=target_user_id
        )
    notice_status = {"bell": "sent" if bell_sent else "failed", "email": email_status}
    try:
        repo.update_recovery_notice_status(str(result["id"]), notice_status)
    except Exception:
        logger.warning("Could not save recovery notice status request_id=%s", result.get("id"))

    return {
        "id": result["id"],
        "targetUserId": result["targetUserId"],
        "referenceCode": result["referenceCode"],
        "state": result["state"],
        "requestedAt": result["requestedAt"],
        "completesAt": completes_at,
        "revision": result["revision"],
        "noticeStatus": notice_status,
    }


def list_recovery_requests(
    owner: AuthenticatedUser, *, state: str | None = None, limit: int = 50
) -> dict[str, Any]:
    result = repo.list_recovery_requests(owner.id, state=state, limit=limit)
    if result.get("result") == "forbidden":
        raise HTTPException(403, "Only the Platform owner can do this.")
    return {"items": result.get("items", [])}


def get_recovery_request(owner: AuthenticatedUser, request_id: str) -> dict[str, Any]:
    result = repo.get_recovery_request(owner.id, request_id)
    outcome = result.get("result")
    if outcome == "forbidden":
        raise HTTPException(403, "Only the Platform owner can do this.")
    if outcome == "not_found":
        raise HTTPException(404, "Recovery request not found.")
    return {key: value for key, value in result.items() if key != "result"}


def _handle_cancel_result(result: dict[str, Any]) -> None:
    outcome = result.get("result")
    if outcome == "ok":
        target_id = result.get("targetUserId")
        if target_id:
            notifications.notify(
                str(target_id),
                "account.mfa_recovery_cancelled",
                {},
                dedupe_key=f"mfa-recovery-cancelled:{result.get('id')}",
            )
        return
    if outcome == "forbidden":
        raise HTTPException(403, "Only the Platform owner or the account holder can cancel this.")
    if outcome == "not_found":
        raise CodedError(404, "recovery_unavailable", "Recovery request not found.")
    if outcome in ("reset_already_applying", "already_completed"):
        raise CodedError(
            409,
            "reset_already_applying",
            "This reset is already taking effect and cannot be cancelled.",
        )
    if outcome == "revision_conflict":
        raise CodedError(409, "revision_conflict", "This request changed. Reload and try again.")
    raise CodedError(409, "recovery_unavailable", "Could not cancel this recovery request.")


def cancel_by_user(
    user: AuthenticatedUser,
    *,
    request_id: str,
    reason: str | None = None,
    revision: int | None = None,
) -> None:
    result = repo.cancel_recovery_request(
        request_id=request_id,
        actor_id=user.id,
        actor_name=user.name,
        actor_kind="user",
        reason=reason,
        revision=revision,
    )
    _handle_cancel_result(result)


def cancel_by_owner(
    owner: AuthenticatedUser,
    *,
    request_id: str,
    reason: str | None = None,
    revision: int | None = None,
) -> None:
    result = repo.cancel_recovery_request(
        request_id=request_id,
        actor_id=owner.id,
        actor_name=owner.name,
        actor_kind="platform_owner",
        reason=reason,
        revision=revision,
    )
    _handle_cancel_result(result)


def cancel_by_veto(cancel_token: str) -> None:
    result = repo.cancel_recovery_by_veto(totp.digest_token(cancel_token))
    _handle_cancel_result(result)


def complete_recovery(request_id: str, lease_token: str | None = None) -> dict[str, Any]:
    result = repo.complete_recovery_request(request_id, lease_token=lease_token)
    outcome = result.get("result")
    if outcome == "wait_not_elapsed":
        raise CodedError(
            409,
            "recovery_wait_not_elapsed",
            f"This reset cannot complete until {result.get('completesAt')}.",
        )
    if outcome == "not_found":
        raise HTTPException(404, "Recovery request not found.")
    if outcome == "cancelled":
        raise CodedError(409, "recovery_cancelled", "This recovery request was cancelled.")
    if outcome == "owner_changed":
        raise CodedError(
            409,
            "owner_changed",
            "The approving Platform owner is no longer active. Request was cancelled.",
        )
    if outcome == "lease_lost":
        raise CodedError(409, "recovery_in_progress", "Another worker is processing this request.")

    target_id = str(result["targetUserId"])
    if not result.get("alreadyCompleted"):
        notifications.notify(
            target_id,
            "account.mfa_recovery_completed",
            {},
            dedupe_key=f"mfa-recovery-completed:{result['id']}",
        )
    return {
        "id": result["id"],
        "targetUserId": target_id,
        "state": "completed",
        "completedAt": result.get("completedAt"),
        "sessionsRevoked": int(result.get("sessionsRevoked", 0)),
        "revision": result.get("revision"),
    }


def process_due_recoveries(limit: int = 10) -> int:
    """Scheduled job entry point: claim and complete recoveries whose 24-hour wait has elapsed."""
    claimed = repo.claim_due_recovery_requests(limit=limit)
    completed = 0
    for item in claimed.get("items", []):
        req_id = str(item["id"])
        lease = str(item["leaseToken"])
        try:
            complete_recovery(req_id, lease_token=lease)
            completed += 1
        except (CodedError, HTTPException):
            logger.warning("Recovery request skipped during job run request_id=%s", req_id)
        except Exception:
            logger.exception("Recovery request failed during job run request_id=%s", req_id)
    return completed
