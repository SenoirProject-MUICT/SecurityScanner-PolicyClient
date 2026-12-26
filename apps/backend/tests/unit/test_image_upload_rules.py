"""Unit tests for the avatar and banner upload rules: object names, replacement, and role checks."""

import re
from types import SimpleNamespace
from typing import NamedTuple
from uuid import UUID

import pytest
from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core import images
from policydesk_api.services import profile_images, workspace_images
from tests.support import pictures

WORKSPACE = "11111111-2222-4333-8444-555555555555"
PNG = pictures.png()


def make_user(user_id: str = "user-1") -> AuthenticatedUser:
    return AuthenticatedUser(
        id=user_id,
        email=f"{user_id}@example.com",
        name="User",
        access_token="token",
        supabase=SimpleNamespace(),
    )


class FakeStorage:
    """Records uploads and removals instead of talking to Supabase Storage."""

    def __init__(self) -> None:
        self.uploads: list[tuple[str, str, bytes, dict]] = []
        self.removed: list[tuple[str, str]] = []
        self.fail_uploads = False

    def from_(self, bucket: str):
        self.bucket = bucket
        return self

    def upload(self, path: str, data: bytes, options: dict):
        if self.fail_uploads:
            raise RuntimeError("storage is down")
        self.uploads.append((self.bucket, path, data, options))
        return {"Key": path}

    def remove(self, paths: list[str]):
        self.removed.extend((self.bucket, path) for path in paths)


@pytest.fixture
def storage(monkeypatch):
    fake = FakeStorage()
    monkeypatch.setattr(profile_images, "get_admin_client", lambda: SimpleNamespace(storage=fake))
    monkeypatch.setattr(workspace_images, "get_admin_client", lambda: SimpleNamespace(storage=fake))
    return fake


@pytest.fixture
def profile_rows(monkeypatch):
    rows: dict[str, str | None] = {}
    monkeypatch.setattr(
        profile_images.repository, "get_avatar_url", lambda _client, user_id: rows.get(user_id)
    )
    monkeypatch.setattr(
        profile_images.repository,
        "set_avatar_url",
        lambda _client, user_id, url: rows.__setitem__(user_id, url),
    )
    monkeypatch.setattr(
        profile_images.repository,
        "clear_avatar_url",
        lambda _client, user_id: rows.__setitem__(user_id, None),
    )
    return rows


class BannerRow(NamedTuple):
    url: str | None
    placeholder: str | None = None


@pytest.fixture
def banner_rows(monkeypatch):
    rows: dict[str, BannerRow] = {}

    def url_of(workspace_id: str) -> str | None:
        return rows[workspace_id].url if workspace_id in rows else None

    monkeypatch.setattr(
        workspace_images.repository,
        "get_banner_url",
        lambda _client, workspace_id: url_of(workspace_id),
    )
    monkeypatch.setattr(
        workspace_images.repository,
        "set_banner_url",
        lambda _client, workspace_id, url, placeholder: rows.__setitem__(
            workspace_id, BannerRow(url, placeholder)
        ),
    )
    monkeypatch.setattr(
        workspace_images.repository,
        "clear_banner_url",
        lambda _client, workspace_id: rows.__setitem__(workspace_id, BannerRow(None)),
    )
    return rows


def test_upload_avatar_uses_an_unguessable_object_name_and_returns_the_public_url(
    storage, profile_rows
):
    result = profile_images.upload_avatar(make_user("user-9"), PNG)

    bucket, path, data, options = storage.uploads[0]
    assert bucket == "avatars"
    assert path.startswith("user-9/")
    object_id = path.removeprefix("user-9/").removesuffix(".webp")
    UUID(object_id)  # a uuid, not a guessable name
    assert data != PNG  # only the converted copy is saved
    assert options["content-type"] == "image/webp"
    assert result["avatarUrl"].endswith(f"/storage/v1/object/public/avatars/{path}")
    assert profile_rows["user-9"] == f"avatars/{path}"


def test_replacing_an_avatar_deletes_the_previous_object(storage, profile_rows):
    user = make_user()
    first = profile_images.upload_avatar(user, PNG)
    second = profile_images.upload_avatar(user, PNG)

    assert first["avatarUrl"] != second["avatarUrl"]
    assert storage.removed == [("avatars", _object_path(first["avatarUrl"], "avatars"))]
    assert profile_rows["user-1"] == f"avatars/{storage.uploads[1][1]}"


def test_an_invalid_avatar_never_reaches_storage_or_the_database(storage, profile_rows):
    with pytest.raises(HTTPException) as refused:
        profile_images.upload_avatar(make_user(), b"GIF89a" + b"0" * 16)

    assert refused.value.status_code == 422
    assert storage.uploads == []
    assert profile_rows == {}


def test_deleting_an_avatar_clears_the_row_and_removes_the_object(storage, profile_rows):
    user = make_user()
    uploaded = profile_images.upload_avatar(user, PNG)

    result = profile_images.delete_avatar(user)

    assert result == {"avatarUrl": None}
    assert profile_rows["user-1"] is None
    assert storage.removed == [("avatars", _object_path(uploaded["avatarUrl"], "avatars"))]


def test_deleting_a_missing_avatar_is_a_no_operation(storage, profile_rows):
    assert profile_images.delete_avatar(make_user()) == {"avatarUrl": None}
    assert storage.removed == []


def test_a_storage_failure_becomes_a_clear_error_and_leaves_the_old_avatar_intact(
    storage, profile_rows
):
    user = make_user()
    profile_images.upload_avatar(user, PNG)
    before = profile_rows["user-1"]
    storage.fail_uploads = True

    with pytest.raises(HTTPException) as refused:
        profile_images.upload_avatar(user, PNG)

    assert refused.value.status_code == 502
    assert profile_rows["user-1"] == before


def test_banner_upload_requires_the_owner(monkeypatch, storage, banner_rows):
    def refuse_owner(_client, _workspace_id, _user_id, detail: str):
        raise HTTPException(status_code=403, detail=detail)

    monkeypatch.setattr(workspace_images, "require_owner", refuse_owner)

    with pytest.raises(HTTPException) as refused:
        workspace_images.upload_banner(make_user(), WORKSPACE, PNG)

    assert refused.value.status_code == 403
    assert storage.uploads == []
    assert banner_rows == {}


def test_banner_upload_uses_the_workspace_folder_and_replaces_the_previous_object(
    monkeypatch, storage, banner_rows
):
    monkeypatch.setattr(workspace_images, "require_owner", lambda *args: None)
    user = make_user()

    first = workspace_images.upload_banner(user, WORKSPACE, PNG)
    second = workspace_images.upload_banner(user, WORKSPACE, PNG)

    bucket, path, _, _ = storage.uploads[0]
    assert bucket == "workspace-banners"
    assert path.startswith(f"{WORKSPACE}/")
    UUID(path.removeprefix(f"{WORKSPACE}/").removesuffix("-wide.webp"))
    assert first["bannerUrl"] != second["bannerUrl"]
    assert storage.removed == [
        ("workspace-banners", _object_path(first["bannerUrl"], "workspace-banners")),
        ("workspace-banners", _object_path(first["bannerIconUrl"], "workspace-banners")),
    ]
    assert banner_rows[WORKSPACE].url == f"workspace-banners/{storage.uploads[2][1]}"


def test_banner_delete_clears_the_row_and_removes_the_object(monkeypatch, storage, banner_rows):
    monkeypatch.setattr(workspace_images, "require_owner", lambda *args: None)
    user = make_user()
    uploaded = workspace_images.upload_banner(user, WORKSPACE, PNG)

    result = workspace_images.delete_banner(user, WORKSPACE)

    assert result == {"bannerUrl": None, "bannerIconUrl": None, "bannerPlaceholder": None}
    assert banner_rows[WORKSPACE] == (None, None)
    assert storage.removed == [
        ("workspace-banners", _object_path(uploaded[key], "workspace-banners"))
        for key in ("bannerUrl", "bannerIconUrl")
    ]


def test_a_previous_url_from_another_host_is_still_removed(storage, profile_rows):
    user = make_user()
    profile_rows["user-1"] = (
        "https://old-host.example.com/storage/v1/object/public/avatars/user-1/abc.png"
    )

    profile_images.upload_avatar(user, PNG)

    assert storage.removed == [("avatars", "user-1/abc.png")]


def test_avatar_and_banner_limits_match_the_product_rules():
    assert images.AVATAR_MAX_BYTES == 10 * 1024 * 1024
    assert images.BANNER_MAX_BYTES == 10 * 1024 * 1024


def _object_path(url: str, bucket: str) -> str:
    match = re.search(rf"/object/public/{re.escape(bucket)}/(.+)$", url)
    assert match, url
    return match.group(1)
