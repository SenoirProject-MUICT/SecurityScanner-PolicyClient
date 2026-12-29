"""Database RPC access for KAN-163 two-step sign-in and 24-hour assisted recovery."""

from typing import Any

from policydesk_api.core.supabase import get_admin_client


def _rpc(name: str, **params: Any) -> Any:
    return get_admin_client().rpc(name, params).execute().data


def get_status(user_id: str) -> dict[str, Any]:
    return _rpc("mfa_get_status", p_user=user_id) or {}


def check_access(user_id: str, workspace_id: str | None = None) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_check_access",
            p_user=user_id,
            p_workspace_id=workspace_id,
        )
        or {}
    )


def start_enrollment(
    user_id: str,
    secret_ciphertext: str,
    enrollment_id: str,
    expires_at: str,
    expected_revision: int | None = None,
    expected_enrolled: bool | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_start_enrollment",
            p_user=user_id,
            p_secret_ciphertext=secret_ciphertext,
            p_enrollment_id=enrollment_id,
            p_expires_at=expires_at,
            p_expected_revision=expected_revision,
            p_expected_enrolled=expected_enrolled,
        )
        or {}
    )


def get_pending_enrollment(user_id: str, enrollment_id: str) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_get_pending_enrollment",
            p_user=user_id,
            p_enrollment_id=enrollment_id,
        )
        or {}
    )


def confirm_enrollment(
    user_id: str,
    enrollment_id: str,
    used_step: int,
    backup_hashes: list[str],
    batch_id: str,
    pending_digest: str | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_confirm_enrollment",
            p_user=user_id,
            p_enrollment_id=enrollment_id,
            p_used_step=used_step,
            p_backup_hashes=backup_hashes,
            p_batch_id=batch_id,
            p_pending_digest=pending_digest,
        )
        or {}
    )


def get_verification_state(user_id: str) -> dict[str, Any]:
    return _rpc("mfa_get_verification_state", p_user=user_id) or {}


def record_totp_step(
    user_id: str, step: int, expected_revision: int | None = None
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_record_totp_step",
            p_user=user_id,
            p_step=step,
            p_expected_revision=expected_revision,
        )
        or {}
    )


def list_unused_backup_codes(user_id: str) -> list[dict[str, Any]]:
    data = _rpc("mfa_list_unused_backup_codes", p_user=user_id)
    return data if isinstance(data, list) else []


def consume_backup_code(user_id: str, code_id: str) -> dict[str, Any]:
    return _rpc("mfa_consume_backup_code", p_user=user_id, p_code_id=code_id) or {}


def replace_backup_codes(
    user_id: str,
    backup_hashes: list[str],
    batch_id: str,
    expected_revision: int | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_replace_backup_codes",
            p_user=user_id,
            p_backup_hashes=backup_hashes,
            p_batch_id=batch_id,
            p_expected_revision=expected_revision,
        )
        or {}
    )


def disable_mfa(user_id: str, expected_revision: int | None = None) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_disable",
            p_user=user_id,
            p_expected_revision=expected_revision,
        )
        or {}
    )


def create_pending_sign_in(
    digest: str,
    user_id: str,
    session_id: str,
    purpose: str,
    tokens_ciphertext: str,
    expires_at: str,
    max_attempts: int = 5,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_create_pending_sign_in",
            p_digest=digest,
            p_user=user_id,
            p_session_id=session_id,
            p_purpose=purpose,
            p_tokens_ciphertext=tokens_ciphertext,
            p_expires_at=expires_at,
            p_max_attempts=max_attempts,
        )
        or {}
    )


def get_pending_sign_in(digest: str) -> dict[str, Any]:
    return _rpc("mfa_get_pending_sign_in", p_digest=digest) or {}


def fail_pending_sign_in(digest: str) -> dict[str, Any]:
    return _rpc("mfa_fail_pending_sign_in", p_digest=digest) or {}


def consume_pending_sign_in(digest: str) -> dict[str, Any]:
    return _rpc("mfa_consume_pending_sign_in", p_digest=digest) or {}


def cancel_pending_sign_in(digest: str) -> dict[str, Any]:
    return _rpc("mfa_cancel_pending_sign_in", p_digest=digest) or {}


def check_rate_limit(key: str, window_seconds: int, max_attempts: int) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_check_rate_limit",
            p_key=key,
            p_window_seconds=window_seconds,
            p_max_attempts=max_attempts,
        )
        or {}
    )


def clear_rate_limit(key: str) -> None:
    _rpc("mfa_clear_rate_limit", p_key=key)


def create_confirmation(
    digest: str,
    user_id: str,
    session_id: str | None,
    action: str,
    expires_at: str,
    target_user_id: str | None = None,
    target_revision: int | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_create_confirmation",
            p_digest=digest,
            p_user=user_id,
            p_session_id=session_id,
            p_action=action,
            p_expires_at=expires_at,
            p_target_user_id=target_user_id,
            p_target_revision=target_revision,
        )
        or {}
    )


def consume_confirmation(
    digest: str,
    user_id: str,
    action: str,
    target_user_id: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_consume_confirmation",
            p_digest=digest,
            p_user=user_id,
            p_action=action,
            p_target_user_id=target_user_id,
            p_session_id=session_id,
        )
        or {}
    )


def set_workspace_requirement(actor_id: str, workspace_id: str, required: bool) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_set_workspace_requirement",
            p_actor=actor_id,
            p_workspace_id=workspace_id,
            p_required=required,
        )
        or {}
    )


def lookup_recovery_target(actor_id: str, email: str) -> dict[str, Any]:
    return _rpc("mfa_lookup_recovery_target", p_actor=actor_id, p_email=email) or {}


def create_recovery_request(
    *,
    actor_id: str,
    actor_name: str,
    target_user_id: str,
    verification_method: str,
    reason: str,
    reference_code: str,
    cancel_token_digest: str | None = None,
    confirmation_digest: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_create_recovery_request",
            p_actor=actor_id,
            p_actor_name=actor_name,
            p_target_user_id=target_user_id,
            p_verification_method=verification_method,
            p_reason=reason,
            p_reference_code=reference_code,
            p_cancel_token_digest=cancel_token_digest,
            p_confirmation_digest=confirmation_digest,
            p_session_id=session_id,
        )
        or {}
    )


def get_recovery_request(actor_id: str, request_id: str) -> dict[str, Any]:
    return _rpc("mfa_get_recovery_request", p_actor=actor_id, p_request_id=request_id) or {}


def list_recovery_requests(
    actor_id: str, state: str | None = None, limit: int = 50
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_list_recovery_requests",
            p_actor=actor_id,
            p_state=state,
            p_limit=limit,
        )
        or {}
    )


def cancel_recovery_request(
    *,
    request_id: str,
    actor_id: str,
    actor_name: str,
    actor_kind: str,
    reason: str | None = None,
    revision: int | None = None,
) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_cancel_recovery_request",
            p_request_id=request_id,
            p_actor=actor_id,
            p_actor_name=actor_name,
            p_actor_kind=actor_kind,
            p_reason=reason,
            p_revision=revision,
        )
        or {}
    )


def cancel_recovery_by_veto(cancel_token_digest: str) -> dict[str, Any]:
    return _rpc("mfa_cancel_recovery_by_veto", p_cancel_token_digest=cancel_token_digest) or {}


def claim_due_recovery_requests(limit: int = 10) -> dict[str, Any]:
    return _rpc("mfa_claim_due_recovery_requests", p_limit=limit) or {}


def complete_recovery_request(request_id: str, lease_token: str | None = None) -> dict[str, Any]:
    return (
        _rpc(
            "mfa_complete_recovery_request",
            p_request_id=request_id,
            p_lease_token=lease_token,
        )
        or {}
    )


def update_recovery_notice_status(request_id: str, notice_status: dict[str, Any]) -> None:
    _rpc(
        "mfa_update_recovery_notice_status",
        p_request_id=request_id,
        p_notice_status=notice_status,
    )
