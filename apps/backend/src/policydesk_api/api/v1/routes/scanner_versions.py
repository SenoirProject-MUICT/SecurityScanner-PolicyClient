from typing import Annotated

from fastapi import APIRouter, Path, Response

from policydesk_api.api.dependencies import CurrentUser, PlatformOwner
from policydesk_api.schemas.scanner_setup import (
    VERSION_NAME,
    ScannerVersionCreate,
    ScannerVersionOut,
    ScannerVersionPatch,
)
from policydesk_api.services import scanner_setup, scanner_versions

router = APIRouter(tags=["scanner"])
platform_router = APIRouter(prefix="/platform/scanner-versions", tags=["platform"])

VersionPath = Annotated[str, Path(pattern=VERSION_NAME.pattern, max_length=64)]


@router.get(
    "/scanner/versions",
    summary="List the published scanner versions",
    responses={401: {"description": "Authentication required"}},
)
def list_scanner_versions(user: CurrentUser) -> list[ScannerVersionOut]:
    """The default version is the latest the platform offers; the setup wizard picks it unless asked otherwise."""
    return [
        ScannerVersionOut.model_validate(row) for row in scanner_setup.list_versions(user.supabase)
    ]


@platform_router.post(
    "",
    status_code=201,
    summary="Publish a scanner version",
    responses={
        403: {"description": "Only the Platform owner can do this"},
        409: {"description": "The version name or commit is already published"},
    },
)
def publish_scanner_version(body: ScannerVersionCreate, user: PlatformOwner) -> ScannerVersionOut:
    row = scanner_versions.change(
        user,
        "create",
        body.version,
        sha=body.pinned_sha,
        notes=body.notes,
        make_default=body.make_default,
    )
    return ScannerVersionOut.model_validate(row)


@platform_router.patch(
    "/{version}",
    summary="Edit a scanner version's notes or make it the default",
    responses={
        403: {"description": "Only the Platform owner can do this"},
        404: {"description": "No such scanner version"},
    },
)
def edit_scanner_version(
    version: VersionPath, body: ScannerVersionPatch, user: PlatformOwner
) -> ScannerVersionOut:
    row = scanner_versions.change(
        user, "update", version, notes=body.notes, make_default=bool(body.make_default)
    )
    return ScannerVersionOut.model_validate(row)


@platform_router.delete(
    "/{version}",
    status_code=204,
    summary="Remove a scanner version that nothing uses",
    responses={
        403: {"description": "Only the Platform owner can do this"},
        404: {"description": "No such scanner version"},
        409: {"description": "The version is the default or is still in use"},
    },
)
def remove_scanner_version(version: VersionPath, user: PlatformOwner) -> Response:
    scanner_versions.change(user, "delete", version)
    return Response(status_code=204)
