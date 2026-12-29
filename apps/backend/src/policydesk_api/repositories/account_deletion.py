"""Service-only RPC wrappers for the KAN-159 delete my account lifecycle."""

from typing import Any


def preview(admin: Any, user_id: str) -> dict[str, Any]:
    return admin.rpc("get_account_deletion_preview", {"p_user": user_id}).execute().data


def issue_confirmation(
    admin: Any,
    user_id: str,
    revision: int,
    token_digest: str,
    ttl_seconds: int = 600,
) -> dict[str, Any]:
    return (
        admin.rpc(
            "issue_account_deletion_confirmation",
            {
                "p_user": user_id,
                "p_revision": revision,
                "p_token_digest": token_digest,
                "p_ttl_seconds": ttl_seconds,
            },
        )
        .execute()
        .data
    )


def accept(
    admin: Any,
    user_id: str,
    confirmation_digest: str,
    revision: int,
    idempotency_key: str,
    status_token_digest: str,
    receipt_ttl_seconds: int = 86400,
) -> dict[str, Any]:
    return (
        admin.rpc(
            "accept_account_deletion",
            {
                "p_user": user_id,
                "p_confirmation_digest": confirmation_digest,
                "p_revision": revision,
                "p_idempotency_key": idempotency_key,
                "p_status_token_digest": status_token_digest,
                "p_receipt_ttl_seconds": receipt_ttl_seconds,
            },
        )
        .execute()
        .data
    )


def claim_job(admin: Any, user_id: str, lease_seconds: int = 300) -> dict[str, Any] | None:
    return (
        admin.rpc(
            "claim_account_deletion_job",
            {"p_user": user_id, "p_lease_seconds": lease_seconds},
        )
        .execute()
        .data
    )


def claim_due(admin: Any, *, limit: int = 25, lease_seconds: int = 300) -> list[dict[str, Any]]:
    return (
        admin.rpc(
            "claim_due_account_deletions",
            {"p_limit": limit, "p_lease_seconds": lease_seconds},
        )
        .execute()
        .data
        or []
    )


def mark_progress(
    admin: Any,
    user_id: str,
    lease_token: str,
    step: str,
    error_type: str | None = None,
) -> dict[str, Any]:
    return (
        admin.rpc(
            "mark_account_deletion_progress",
            {
                "p_user": user_id,
                "p_lease_token": lease_token,
                "p_step": step,
                "p_error_type": error_type,
            },
        )
        .execute()
        .data
    )


def status(admin: Any, status_token_digest: str) -> dict[str, Any]:
    return (
        admin.rpc(
            "get_account_deletion_status",
            {"p_status_token_digest": status_token_digest},
        )
        .execute()
        .data
    )
