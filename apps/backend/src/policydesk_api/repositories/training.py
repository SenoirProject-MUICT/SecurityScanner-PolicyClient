from typing import Any


def _rpc(client: Any, operation: str, params: dict) -> Any:
    return client.rpc(operation, params).execute().data


def get_settings(client: Any, workspace_id: str) -> dict:
    result = (
        client.table("training_settings")
        .select("retention_days,updated_by,updated_at")
        .eq("workspace_id", workspace_id)
        .maybe_single()
        .execute()
    )
    return (result.data if result else None) or {"retention_days": None}


def set_retention(client: Any, workspace_id: str, retention_days: int | None) -> dict:
    return _rpc(
        client,
        "set_training_retention",
        {"p_workspace_id": workspace_id, "p_retention_days": retention_days},
    )


def set_excluded(client: Any, workspace_id: str, sample_id: str, excluded: bool) -> dict:
    return _rpc(
        client,
        "set_training_sample_excluded",
        {"p_workspace_id": workspace_id, "p_sample_id": sample_id, "p_excluded": excluded},
    )


def claim_jobs(admin: Any, limit: int, lease_seconds: int, workspace_id: str | None) -> list[dict]:
    return _rpc(
        admin,
        "claim_training_capture_jobs",
        {"p_limit": limit, "p_lease_seconds": lease_seconds, "p_workspace_id": workspace_id},
    )


def finish_job(
    admin: Any,
    sample_id: str,
    lease_token: str,
    retry_seconds: int | None,
    error: str | None,
    refund: bool = False,
) -> None:
    _rpc(
        admin,
        "finish_training_capture_job",
        {
            "p_sample_id": sample_id,
            "p_lease_token": lease_token,
            "p_retry_seconds": retry_seconds,
            "p_error": error,
            "p_refund": refund,
        },
    )


def abandon_job(admin: Any, sample_id: str, lease_token: str, detail: str) -> None:
    _rpc(
        admin,
        "abandon_training_capture",
        {"p_sample_id": sample_id, "p_lease_token": lease_token, "p_detail": detail},
    )


def store_file(
    admin: Any,
    sample_id: str,
    lease_token: str,
    path: str,
    status: str,
    text: str | None,
    detail: str | None,
) -> str | None:
    return _rpc(
        admin,
        "store_training_sample_file",
        {
            "p_sample_id": sample_id,
            "p_lease_token": lease_token,
            "p_path": path,
            "p_status": status,
            "p_text": text,
            "p_detail": detail,
        },
    )


def get_sample_target(admin: Any, sample_id: str) -> dict | None:
    result = (
        admin.table("training_samples")
        .select("id,workspace_id,repository_id,head_sha")
        .eq("id", sample_id)
        .maybe_single()
        .execute()
    )
    return result.data if result else None


def list_pending_files(admin: Any, sample_id: str) -> list[dict]:
    return (
        admin.table("training_sample_files")
        .select("path,sha256")
        .eq("sample_id", sample_id)
        .eq("status", "pending")
        .order("path")
        .execute()
        .data
    )


def purge_expired(admin: Any, limit: int) -> int:
    return _rpc(admin, "purge_expired_training_text", {"p_limit": limit})
