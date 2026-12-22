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


# --- reads and downloads (B6b). Screen reads take the caller's own client. Exports and the
# download log take the service-role client and the acting person, so that nobody can reach them
# without the API's log entry, size cap and rate limit; the database repeats the role check.


def list_samples(
    client: Any,
    workspace_id: str,
    filters: dict,
    after: tuple[str, str] | None,
    limit: int,
) -> list[dict]:
    return _rpc(
        client,
        "list_training_samples",
        {
            "p_workspace_id": workspace_id,
            "p_filters": filters,
            "p_after_decided_at": after[0] if after else None,
            "p_after_id": after[1] if after else None,
            "p_limit": limit,
        },
    )


def summary(client: Any, workspace_id: str, filters: dict) -> dict:
    return _rpc(client, "training_summary", {"p_workspace_id": workspace_id, "p_filters": filters})


def get_sample(client: Any, workspace_id: str, sample_id: str, text_budget: int) -> dict:
    return _rpc(
        client,
        "get_training_sample",
        {"p_workspace_id": workspace_id, "p_sample_id": sample_id, "p_text_budget": text_budget},
    )


def get_file(client: Any, workspace_id: str, sample_id: str, file_id: str) -> dict:
    return _rpc(
        client,
        "get_training_file",
        {"p_workspace_id": workspace_id, "p_sample_id": sample_id, "p_file_id": file_id},
    )


def export_count(
    admin: Any, actor_id: str, workspace_id: str, filters: dict, fine_tuning: bool
) -> dict:
    return _rpc(
        admin,
        "training_export_count",
        {
            "p_actor_id": actor_id,
            "p_workspace_id": workspace_id,
            "p_filters": filters,
            "p_fine_tuning": fine_tuning,
        },
    )


def export_samples(
    admin: Any,
    actor_id: str,
    workspace_id: str,
    filters: dict,
    *,
    fine_tuning: bool,
    full: bool,
    after: tuple[str, str] | None,
    limit: int,
) -> list[dict]:
    return _rpc(
        admin,
        "training_export_samples",
        {
            "p_actor_id": actor_id,
            "p_workspace_id": workspace_id,
            "p_filters": filters,
            "p_fine_tuning": fine_tuning,
            "p_full": full,
            "p_after_decided_at": after[0] if after else None,
            "p_after_id": after[1] if after else None,
            "p_limit": limit,
        },
    )


def export_files(
    admin: Any,
    actor_id: str,
    workspace_id: str,
    sample_id: str,
    *,
    after_path: str | None,
    limit: int,
    with_text: bool,
    only_text: bool,
) -> list[dict]:
    return _rpc(
        admin,
        "training_export_files",
        {
            "p_actor_id": actor_id,
            "p_workspace_id": workspace_id,
            "p_sample_id": sample_id,
            "p_after_path": after_path,
            "p_limit": limit,
            "p_with_text": with_text,
            "p_only_text": only_text,
        },
    )


def current_risk_types(client: Any, workspace_id: str) -> dict:
    return _rpc(client, "read_scan_risk_types", {"p_workspace_id": workspace_id, "p_version": None})


def start_download(
    admin: Any,
    actor_id: str,
    workspace_id: str,
    fmt: str,
    filters: dict,
    samples: int,
    examples: int,
) -> dict:
    return _rpc(
        admin,
        "start_training_download",
        {
            "p_actor_id": actor_id,
            "p_workspace_id": workspace_id,
            "p_format": fmt,
            "p_filters": filters,
            "p_sample_count": samples,
            "p_example_count": examples,
        },
    )


def finish_download(
    admin: Any, download_id: str, status: str, samples: int, examples: int, sent_bytes: int
) -> None:
    _rpc(
        admin,
        "finish_training_download",
        {
            "p_download_id": download_id,
            "p_status": status,
            "p_sent_samples": samples,
            "p_sent_examples": examples,
            "p_sent_bytes": sent_bytes,
        },
    )


def list_downloads(
    client: Any, workspace_id: str, after: tuple[str, str] | None, limit: int
) -> list[dict]:
    return _rpc(
        client,
        "list_training_downloads",
        {
            "p_workspace_id": workspace_id,
            "p_after_created_at": after[0] if after else None,
            "p_after_id": after[1] if after else None,
            "p_limit": limit,
        },
    )
