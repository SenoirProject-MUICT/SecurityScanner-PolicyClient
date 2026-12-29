from functools import partial
from typing import cast
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.permissions import (
    require_reviewer_or_above,
    require_security_admin_or_owner,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import repository_integrations as repositories
from policydesk_api.schemas.scanner_repository import (
    RepositoryScannerStatus,
    ScannerConnectionResult,
    ScannerSettings,
    ScannerSettingsPatch,
)
from policydesk_api.services import scan_import, scanner_connection, scanner_status

router = APIRouter(
    prefix="/repositories/{repository_id}/scanner",
    tags=["scanner"],
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Workspace membership or role does not allow this action"},
        404: {"description": "Linked repository not found"},
        409: {"description": "The repository is disconnected from GitHub, so it is read-only"},
    },
)
DISCONNECTED = (
    "This repository is disconnected from GitHub, so it is read-only. Reconnect it to make changes."
)


def _linked_repo(user: CurrentUser, workspace: str, repository_id: UUID) -> dict:
    repo = repositories.get_repository_row(user.supabase, str(repository_id), workspace)
    if repo and repo["connection_id"] is None:
        raise HTTPException(status_code=409, detail=DISCONNECTED)
    if not repo or not repo["is_linked"]:
        raise HTTPException(status_code=404, detail="Linked repository not found.")
    return repo


def _connection(user: CurrentUser, repo: dict) -> dict | None:
    connection = repositories.get_connection_row(
        user.supabase, repo["connection_id"], repo["workspace_id"]
    )
    return connection if repositories.is_connection_usable(connection) else None


def _settings(user: CurrentUser, repo: dict) -> ScannerSettings:
    audit = "repository_scanner_trust_events"
    rows = (
        user.supabase.table("repository_scanner_settings")
        .select(
            "workflow_path_override,check_name,artifact_name,trust_default_branch_only,"
            f"{audit}(enabled,changed_by,changed_by_name,changed_at)"
        )
        .eq("repository_id", repo["id"])
        .order("id", desc=True, foreign_table=audit)
        .limit(1, foreign_table=audit)
        .execute()
        .data
    )
    config = cast(dict, rows[0]) if rows else {}
    events = config.get(audit, [])
    versions = (
        user.supabase.table("scanner_versions")
        .select("version,pinned_sha,is_default")
        .order("is_default", desc=True)
        .order("created_at", desc=True)
        .execute()
        .data
    )
    return ScannerSettings.model_validate(
        {
            **config,
            "artifact_name": config.get("artifact_name") or "skillscan-record",
            "trust_change": events[0] if events else None,
            "versions": versions,
        }
    )


def _save_settings(user: CurrentUser, repository_id: str, patch: dict) -> None:
    table = user.supabase.table("repository_scanner_settings")
    updated = table.update(patch).eq("repository_id", repository_id).execute()
    if not updated.data:
        try:
            table.insert({"repository_id": repository_id, **patch}).execute()
        except APIError as error:
            if error.code != "23505":
                raise
            # Detection or a second editor created the row after the first UPDATE.
            table.update(patch).eq("repository_id", repository_id).execute()


@router.get("", summary="Read repository scanner status")
def repository_scanner_status(
    repository_id: UUID, workspace_id: UUID, user: CurrentUser
) -> RepositoryScannerStatus:
    workspace = str(workspace_id)
    require_reviewer_or_above(user.supabase, workspace, user.id)
    repo = _linked_repo(user, workspace, repository_id)
    return scanner_status.repository_status(
        user.supabase, get_admin_client(), _connection(user, repo), repo
    )


@router.get("/settings", summary="Read scanner overrides and trust settings")
def get_scanner_settings(
    repository_id: UUID, workspace_id: UUID, user: CurrentUser
) -> ScannerSettings:
    workspace = str(workspace_id)
    require_reviewer_or_above(user.supabase, workspace, user.id)
    return _settings(user, _linked_repo(user, workspace, repository_id))


@router.patch("/settings", summary="Update scanner overrides or the audited trust switch")
def update_scanner_settings(
    repository_id: UUID, workspace_id: UUID, body: ScannerSettingsPatch, user: CurrentUser
) -> ScannerSettings:
    workspace = str(workspace_id)
    require_security_admin_or_owner(
        user.supabase,
        workspace,
        user.id,
        "Only workspace owners and security admins can edit scanner settings.",
    )
    repo = _linked_repo(user, workspace, repository_id)
    patch = body.model_dump(exclude_unset=True)
    if patch:
        try:
            _save_settings(user, repo["id"], patch)
        except APIError as error:
            if error.code != "PT409":  # disconnected since the lookup above
                raise
            raise HTTPException(status_code=409, detail=DISCONNECTED) from error
    return _settings(user, repo)


@router.post(
    "/test-connection",
    summary="Test GitHub App access and scanner connectivity",
    responses={
        200: {
            "headers": {
                "Retry-After": {
                    "description": "Seconds until another probe can be started when returning a cached result.",
                    "schema": {"type": "integer", "minimum": 1},
                }
            }
        },
        429: {"description": "The repository cooldown or the shared GitHub read budget is active"},
    },
)
def test_scanner_connection(
    repository_id: UUID, workspace_id: UUID, user: CurrentUser, response: Response
) -> ScannerConnectionResult:
    workspace = str(workspace_id)
    require_reviewer_or_above(user.supabase, workspace, user.id)
    repo = _linked_repo(user, workspace, repository_id)
    config = scan_import.scanner_settings(user.supabase, repo)
    is_trusted = partial(scanner_status.is_current_trusted_attempt, user.supabase, repo)
    result, retry_after = scanner_connection.test_connection(
        get_admin_client(), _connection(user, repo), repo, config, is_trusted
    )
    if retry_after is not None:
        response.headers["Retry-After"] = str(retry_after)
    return result
