"""KAN-159 delete my account lifecycle: pre-flight, confirmation, atomic cutoff, and cleanup."""

import logging
import re
import secrets
from typing import Any

import httpx
from fastapi import HTTPException
from fastapi.responses import JSONResponse

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.core.rate_limit import get_sign_in_limiter, too_many_attempts
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import account_deletion as repo
from policydesk_api.services import account_passwords as passwords
from policydesk_api.services import account_proofs, profile_images
from policydesk_api.services import device_sessions as sessions

logger = logging.getLogger("policydesk.api.account_deletion")

CONFIRMATION_TTL_SECONDS = 600
RECEIPT_TTL_SECONDS = 86400
_TOTP_PATTERN = re.compile(r"^\d{6}$")


class OwnerTransferRequiredError(HTTPException):
    """409 carrying the updated blocker summary when ownership blocks account deletion."""

    def __init__(self, blockers: list[dict[str, Any]], revision: int | None = None) -> None:
        super().__init__(
            status_code=409,
            detail="Transfer platform and workspace ownership before deleting your account.",
        )
        self.code = "owner_transfer_required"
        self.blockers = blockers
        self.revision = revision

    def to_response(self) -> JSONResponse:
        content: dict[str, Any] = {
            "detail": self.detail,
            "code": self.code,
            "blockers": self.blockers,
        }
        if self.revision is not None:
            content["revision"] = self.revision
        return JSONResponse(status_code=self.status_code, content=content)


def _rate_limit_overrides() -> dict[str, Any]:
    from policydesk_api.services.administration import effective_limits

    return effective_limits()


def _verify_current_password(user: AuthenticatedUser, current_password: str) -> None:
    settings = get_settings()
    overrides = _rate_limit_overrides()
    limiter = get_sign_in_limiter()
    window = overrides.get("windowMinutes")
    limiter.set_window(window * 60 if window is not None else settings.rate_limit_window_seconds)
    key = f"user:{user.id}"
    limit = overrides.get(
        "passwordChangeFailuresPerUser", settings.password_change_failures_per_user
    )
    wait = limiter.retry_after(key, limit)
    if wait is not None:
        raise too_many_attempts(wait)
    stamp = limiter.record(key)
    try:
        matches = passwords.current_password_matches(user.id, current_password)
        if matches is None:
            _verify_password_via_auth_grant(user.email, current_password)
        elif not matches:
            raise sessions.SessionError(
                400, "current_password_incorrect", "Current password is incorrect."
            )
    except sessions.SessionError as error:
        if error.code != "current_password_incorrect":
            limiter.release(key, stamp)
        raise
    except BaseException:
        limiter.release(key, stamp)
        raise
    limiter.clear(key)


def _verify_password_via_auth_grant(email: str, password: str) -> None:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(status_code=503, detail="Authentication is not configured on the API.")
    headers = {"apikey": settings.supabase_anon_key}
    try:
        with httpx.Client(base_url=f"{settings.supabase_url}/auth/v1", timeout=20) as client:
            response = client.post(
                "token?grant_type=password",
                json={"email": email, "password": password},
                headers=headers,
            )
            if response.is_server_error:
                raise sessions.unavailable()
            if response.status_code in (400, 401):
                raise sessions.SessionError(
                    400, "current_password_incorrect", "Current password is incorrect."
                )
            if not response.is_success:
                raise sessions.unavailable()
            data = response.json() if response.content else {}
            temp_token = data.get("access_token") if isinstance(data, dict) else None
            if temp_token:
                try:
                    client.post(
                        "logout?scope=local",
                        headers={**headers, "Authorization": f"Bearer {temp_token}"},
                    )
                except httpx.RequestError:
                    logger.warning("Could not discard temporary password-check session")
    except httpx.RequestError as exc:
        raise sessions.unavailable() from exc


def _delete_auth_user(user_id: str) -> None:
    """Hard-delete the Auth user via Supabase Admin API; 404 means already deleted."""
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        raise RuntimeError("Supabase admin credentials are not configured.")
    headers = {
        "apikey": settings.supabase_service_role_key,
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
    }
    with httpx.Client(base_url=f"{settings.supabase_url}/auth/v1", timeout=20) as client:
        response = client.delete(f"admin/users/{user_id}", headers=headers)
    if response.status_code == 404:
        return
    if not response.is_success:
        raise RuntimeError(f"Auth admin delete failed with status {response.status_code}.")


def _process_claimed_job(admin: Any, job: dict[str, Any]) -> bool:
    """Run idempotent storage and Auth cleanup for one leased job. Returns True on success."""
    user_id = str(job["user_id"])
    lease_token = str(job["lease_token"])
    storage_cleaned = bool(job.get("storage_cleaned_at")) or job.get("state") == "storage_cleaned"
    try:
        if not storage_cleaned:
            profile_images.remove_all_files_checked(admin, user_id)
            marked = repo.mark_progress(admin, user_id, lease_token, "storage_cleaned")
            if marked.get("result") == "lease_lost":
                return True
        _delete_auth_user(user_id)
        # Final sweep after Auth deletion (including retries after 404) so an avatar upload that
        # raced the initial cleanup while the Auth row still existed cannot remain in storage.
        profile_images.remove_all_files_checked(admin, user_id)
        finished = repo.mark_progress(admin, user_id, lease_token, "completed")
        if finished.get("result") == "lease_lost":
            return True
        if finished.get("result") == "auth_user_still_exists":
            repo.mark_progress(admin, user_id, lease_token, "retry", "AuthUserStillExists")
            return False
    except Exception as error:
        error_type = type(error).__name__
        logger.warning(
            "Account deletion cleanup retry scheduled job_id=%s error_type=%s",
            user_id,
            error_type,
        )
        repo.mark_progress(admin, user_id, lease_token, "retry", error_type)
        return False
    logger.info("Account deletion completed job_id=%s", user_id)
    return True


def preview(user: AuthenticatedUser) -> dict[str, Any]:
    data = repo.preview(get_admin_client(), user.id)
    if data.get("result") == "deleting":
        raise CodedError(409, "deletion_in_progress", "This account is already being deleted.")
    return {
        "canDelete": data["canDelete"],
        "blockers": data["blockers"],
        "affectedKeyCount": data["affectedKeyCount"],
        "affectedWorkspaceCount": data["affectedWorkspaceCount"],
        "revision": data["revision"],
    }


def confirm(
    user: AuthenticatedUser,
    *,
    current_password: str,
    revision: int,
    totp_code: str | None = None,
) -> dict[str, Any]:
    if passwords.reset_pending(user.id):
        raise CodedError(
            409,
            "recovery_in_progress",
            "This password is already being changed. Try again in a few minutes.",
        )
    _verify_current_password(user, current_password)
    if totp_code is not None and not _TOTP_PATTERN.fullmatch(totp_code.strip()):
        raise CodedError(422, "mfa_code_invalid", "Enter a valid 6-digit verification code.")

    admin = get_admin_client()
    state = repo.preview(admin, user.id)
    if state.get("result") == "deleting":
        raise CodedError(409, "deletion_in_progress", "This account is already being deleted.")
    if state.get("hasVerifiedMfa"):
        raise CodedError(
            403,
            "proof_required",
            "Two-step verification is required before deleting this account.",
        )

    token = secrets.token_hex(32)
    result = repo.issue_confirmation(
        admin,
        user.id,
        revision,
        account_proofs.digest_of(token),
        CONFIRMATION_TTL_SECONDS,
    )
    outcome = result.get("result")
    if outcome == "deletion_in_progress":
        raise CodedError(409, "deletion_in_progress", "This account is already being deleted.")
    if outcome == "proof_required":
        raise CodedError(
            403,
            "proof_required",
            "Two-step verification is required before deleting this account.",
        )
    if outcome == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "Your account details changed before deletion could be confirmed. Refresh and try again.",
        )
    if outcome == "owner_transfer_required":
        raise OwnerTransferRequiredError(result.get("blockers") or [], result.get("revision"))
    return {"confirmationToken": token, "expiresAt": result["expiresAt"]}


def accept(
    user: AuthenticatedUser,
    *,
    confirmation_token: str,
    revision: int,
    idempotency_key: str,
) -> dict[str, Any]:
    admin = get_admin_client()
    status_token = secrets.token_hex(32)
    result = repo.accept(
        admin,
        user.id,
        account_proofs.digest_of(confirmation_token),
        revision,
        idempotency_key,
        account_proofs.digest_of(status_token),
        RECEIPT_TTL_SECONDS,
    )
    outcome = result.get("result")
    if outcome == "deletion_in_progress":
        raise CodedError(409, "deletion_in_progress", "This account is already being deleted.")
    if outcome == "proof_required":
        raise CodedError(
            403, "proof_required", "Confirm your password again before deleting your account."
        )
    if outcome == "revision_conflict":
        raise CodedError(
            409,
            "revision_conflict",
            "Your account details changed before it could be deleted. Refresh and try again.",
        )
    if outcome == "owner_transfer_required":
        raise OwnerTransferRequiredError(result.get("blockers") or [], result.get("revision"))

    logger.info("Account deletion accepted job_id=%s", user.id)
    # Run the durable cleanup step immediately on best-effort basis; the retry job finishes it on
    # any transient storage or Auth error.
    try:
        claimed = repo.claim_job(admin, user.id, lease_seconds=300)
        if claimed:
            _process_claimed_job(admin, claimed)
    except Exception as error:
        logger.warning(
            "Immediate account deletion cleanup deferred job_id=%s error_type=%s",
            user.id,
            type(error).__name__,
        )

    return {
        "state": "deleting",
        "statusToken": status_token,
        "expiresAt": result["expiresAt"],
    }


def get_status(status_token: str) -> dict[str, Any]:
    result = repo.status(get_admin_client(), account_proofs.digest_of(status_token))
    if result.get("result") != "ok":
        raise CodedError(404, "receipt_unavailable", "This status receipt is unavailable.")
    return {"state": result["state"]}


def purge_due(*, batch_size: int = 25, lease_seconds: int = 300, max_batches: int = 100) -> int:
    """Retry incomplete account deletions (avatar storage cleanup and verified Auth deletion)."""
    admin = get_admin_client()
    failures = 0
    seen: set[str] = set()
    for _ in range(max_batches):
        jobs = repo.claim_due(admin, limit=batch_size, lease_seconds=lease_seconds)
        if not jobs:
            break
        progressed = False
        for job in jobs:
            user_id = str(job["user_id"])
            if user_id in seen:
                continue
            seen.add(user_id)
            progressed = True
            if not _process_claimed_job(admin, job):
                failures += 1
        if not progressed:
            break
    return failures
