"""Stored pictures are bucket paths; the link is built from the current configuration when read.

A database value can come from anyone who can write the column, so only
`<known bucket>/<the row's own id>/<image file>` ever becomes a link or a removal.
"""

import asyncio
import time
from types import SimpleNamespace

import pytest

from policydesk_api.api.v1.routes import auth
from policydesk_api.core.config import get_settings
from policydesk_api.services import avatars, profile_images, workspace_images, workspace_settings
from tests.unit.test_avatar_urls import ProfilesTable
from tests.unit.test_image_upload_rules import (  # noqa: F401 - pytest fixtures
    PNG,
    BannerRow,
    banner_rows,
    make_user,
    profile_rows,
    storage,
)

USER = "user-1"
WORKSPACE = "ws-1"
OLD_HOST = "http://127.0.0.1:54321/storage/v1/object/public"
BASE = "https://zentra.example.com:8443"
PUBLIC = f"{BASE}/storage/v1/object/public"


@pytest.fixture(autouse=True)
def configured(monkeypatch):
    monkeypatch.setenv("POLICYDESK_SUPABASE_URL", "http://127.0.0.1:54321")
    monkeypatch.setenv("POLICYDESK_SUPABASE_PUBLIC_URL", BASE)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def read_avatar(stored: str, user_id: str = USER) -> str | None:
    admin = ProfilesTable([{"id": user_id, "avatar_url": stored}])
    return avatars.avatar_urls_by_user(admin, [user_id]).get(user_id)


@pytest.mark.parametrize(
    "stored",
    [
        f"avatars/{USER}/abc.png",
        f"{OLD_HOST}/avatars/{USER}/abc.png",
        # Older storage clients ended public URLs with an empty query.
        f"{OLD_HOST}/avatars/{USER}/abc.png?",
        f"https://project.supabase.co/storage/v1/object/public/avatars/{USER}/abc.png",
    ],
)
def test_new_and_old_rows_use_the_configured_address(stored):
    assert read_avatar(stored) == f"{PUBLIC}/avatars/{USER}/abc.png"


def test_without_a_public_address_links_use_the_supabase_address(monkeypatch):
    monkeypatch.delenv("POLICYDESK_SUPABASE_PUBLIC_URL")
    get_settings.cache_clear()

    assert read_avatar(f"avatars/{USER}/abc.png") == f"{OLD_HOST}/avatars/{USER}/abc.png"


def test_changing_the_address_changes_the_links_of_stored_rows(monkeypatch):
    stored = f"avatars/{USER}/abc.png"
    assert read_avatar(stored) == f"{PUBLIC}/{stored}"

    monkeypatch.setenv("POLICYDESK_SUPABASE_PUBLIC_URL", "http://192.168.1.20:5173/")
    get_settings.cache_clear()

    assert read_avatar(stored) == f"http://192.168.1.20:5173/storage/v1/object/public/{stored}"


HOSTILE = [
    "https://evil.example.com/pixel.png",
    "https://avatars.githubusercontent.com/u/1?v=4",
    "javascript:alert(1)//object/public/avatars/user-1/abc.png",
    "data:image/png;base64,AAAA",
    "//evil.example.com/storage/v1/object/public/avatars/user-1/abc.png",
    "/rest/v1/profiles",
    f"private-bucket/{USER}/abc.png",
    f"{OLD_HOST}/private-bucket/{USER}/abc.png",
    f"workspace-banners/{USER}/abc.png",
    f"avatars/{USER}/../../../rest/v1/profiles",
    f"avatars/{USER}/..",
    "avatars/../user-1/abc.png",
    f"avatars/{USER}/%2e%2e%2fsecret.png",
    f"avatars/{USER}/nested/abc.png",
    f"avatars/{USER}\\abc.png",
    f"avatars/{USER}/abc.png?token=x",
    f"avatars/{USER}/abc.png#x",
    f"avatars/{USER}/abc.png\n",
    f"avatars/{USER}/abc.svg",
    "avatars/someone-else/abc.png",
    f"{OLD_HOST}/avatars/someone-else/abc.png",
]


@pytest.mark.parametrize("stored", HOSTILE)
def test_a_value_that_is_not_the_persons_own_picture_gives_no_link(stored):
    assert read_avatar(stored) is None


@pytest.mark.parametrize("stored", HOSTILE)
def test_a_hostile_value_never_removes_an_object(storage, profile_rows, stored):  # noqa: F811
    profile_rows[USER] = stored

    profile_images.delete_avatar(make_user(USER))

    assert storage.removed == []
    assert profile_rows[USER] is None


def test_uploads_save_only_the_bucket_path(monkeypatch, storage, profile_rows, banner_rows):  # noqa: F811
    monkeypatch.setattr(workspace_images, "require_owner", lambda *args: None)

    avatar = profile_images.upload_avatar(make_user(USER), PNG)
    banner = workspace_images.upload_banner(make_user(USER), WORKSPACE, PNG)

    (_, avatar_path, *_), (_, banner_path, *_), _icon = storage.uploads
    assert profile_rows[USER] == f"avatars/{avatar_path}"
    assert banner_rows[WORKSPACE].url == f"workspace-banners/{banner_path}"
    assert avatar == {"avatarUrl": f"{PUBLIC}/avatars/{avatar_path}"}
    assert banner["bannerUrl"] == f"{PUBLIC}/workspace-banners/{banner_path}"


@pytest.mark.parametrize("prefix", ["", f"{OLD_HOST}/"])
def test_replace_and_delete_remove_the_file_of_old_and_new_rows(
    monkeypatch,
    storage,  # noqa: F811
    profile_rows,  # noqa: F811
    banner_rows,  # noqa: F811
    prefix,
):
    monkeypatch.setattr(workspace_images, "require_owner", lambda *args: None)
    user = make_user(USER)
    profile_rows[USER] = f"{prefix}avatars/{USER}/old.png"
    banner_rows[WORKSPACE] = BannerRow(f"{prefix}workspace-banners/{WORKSPACE}/old.png")

    profile_images.upload_avatar(user, PNG)
    workspace_images.upload_banner(user, WORKSPACE, PNG)
    assert storage.removed == [
        ("avatars", f"{USER}/old.png"),
        ("workspace-banners", f"{WORKSPACE}/old.png"),
    ]

    storage.removed.clear()
    profile_rows[USER] = f"{prefix}avatars/{USER}/old.png"
    banner_rows[WORKSPACE] = BannerRow(f"{prefix}workspace-banners/{WORKSPACE}/old.png")

    profile_images.delete_avatar(user)
    workspace_images.delete_banner(user, WORKSPACE)
    assert storage.removed == [
        ("avatars", f"{USER}/old.png"),
        ("workspace-banners", f"{WORKSPACE}/old.png"),
    ]


class OwnProfile:
    """table("profiles").select(...).eq(...).maybe_single().execute() for one row."""

    def __init__(self, stored):
        self.stored = stored

    def __getattr__(self, _name):
        return lambda *args, **kwargs: self

    def execute(self):
        return SimpleNamespace(data={"avatar_url": self.stored})


def test_the_signed_in_persons_own_picture_is_built_the_same_way(monkeypatch):
    stored = f"{OLD_HOST}/avatars/{USER}/abc.png"
    expected = f"{PUBLIC}/avatars/{USER}/abc.png"
    assert auth._own_avatar_url(OwnProfile(stored), USER) == expected

    class Client:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return None

        async def get(self, *_args, **_kwargs):
            return SimpleNamespace(status_code=200, json=lambda: [{"avatar_url": stored}])

    monkeypatch.setenv("POLICYDESK_SUPABASE_ANON_KEY", "anon")
    get_settings.cache_clear()
    monkeypatch.setattr(auth.httpx, "AsyncClient", Client)

    assert asyncio.run(auth._avatar_url_with_token("token", USER)) == expected


def test_workspace_settings_build_the_banner_link(monkeypatch):
    monkeypatch.setattr(
        workspace_settings, "require_reviewer_or_above", lambda *args: {"role": "owner"}
    )
    monkeypatch.setattr(workspace_settings.repository, "get_review_enabled", lambda *args: True)
    monkeypatch.setattr(
        workspace_settings.repository, "count_policies_with_status", lambda *args: 0
    )
    monkeypatch.setattr(
        workspace_settings.workspaces_repository,
        "get_banner",
        lambda *args: {
            "banner_url": f"{OLD_HOST}/workspace-banners/{WORKSPACE}/b.webp",
            "banner_placeholder": None,
        },
    )

    result = workspace_settings.get_settings(make_user(USER), WORKSPACE)

    assert result["bannerUrl"] == f"{PUBLIC}/workspace-banners/{WORKSPACE}/b.webp"


def test_a_long_hostile_value_is_refused_quickly():
    started = time.perf_counter()

    assert read_avatar("http://" + "!" * 40_000) is None

    assert time.perf_counter() - started < 0.5
