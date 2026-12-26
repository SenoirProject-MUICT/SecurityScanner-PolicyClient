"""The picture maintenance command against a real database and real storage.

The command works on every row and file, and the other tests share this database, so these tests
narrow what it sees to the rows and folders they made themselves.
"""

from uuid import uuid4

import httpx
import pytest

from policydesk_api import pictures_cli
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.services import picture_backfill
from tests.support import pictures
from tests.support.audit_capture import added, mark, one


@pytest.fixture
def only_mine(monkeypatch):
    """Returns the set of user and workspace ids the command may see."""
    ids: set[str] = set()

    def narrowed(real):
        def page(client, after, limit):
            rows = real(client, None, 1000)
            mine = [row for row in rows if row["id"] in ids and (not after or row["id"] > after)]
            return mine[:limit]

        return page

    for module, name in (
        (picture_backfill.profiles, "list_avatars"),
        (picture_backfill.workspaces, "list_banners"),
    ):
        monkeypatch.setattr(module, name, narrowed(getattr(module, name)))
    walk = picture_backfill._walk

    def my_files(admin, bucket, folder):
        return (
            (name, size)
            for name, size in walk(admin, bucket, folder)
            if name.split("/", 1)[0] in ids
        )

    monkeypatch.setattr(picture_backfill, "_walk", my_files)
    return ids


def put(bucket: str, name: str, data: bytes, content_type: str) -> None:
    get_admin_client().storage.from_(bucket).upload(name, data, {"content-type": content_type})


def loads(stored: str) -> bool:
    url = (
        get_admin_client()
        .storage.from_(stored.partition("/")[0])
        .get_public_url(stored.partition("/")[2])
    )
    return httpx.get(url, timeout=20).status_code == 200


def test_old_pictures_are_converted_logged_as_system_and_cleaned_up_later(
    team, db, only_mine, capsys
):
    user, workspace = team.admin.id, team.workspace
    only_mine.update((user, workspace))
    face = f"avatars/{user}/{uuid4()}.jpg"
    top = f"workspace-banners/{workspace}/{uuid4()}.png"
    put("avatars", face.partition("/")[2], pictures.phone_photo(), "image/jpeg")
    put("workspace-banners", top.partition("/")[2], pictures.png((1600, 600)), "image/png")
    # As rows were written before #269: a full address, here with the trailing "?" of old clients.
    address = f"http://old-host.invalid:54321/storage/v1/object/public/{top}?"
    assert db.update("profiles", {"avatar_url": face}, id=user).is_success
    assert db.update("workspaces", {"banner_url": address}, id=workspace).is_success

    def rows() -> tuple[str, str, str | None]:
        profile = db.select("profiles", id=user)[0]
        row = db.select("workspaces", id=workspace)[0]
        return profile["avatar_url"], row["banner_url"], row["banner_placeholder"]

    before = mark(workspace)
    assert pictures_cli.main([]) == 0
    assert rows() == (face, address, None)
    assert "To convert: 2 pictures" in capsys.readouterr().out

    assert pictures_cli.main(["--convert"]) == 0, capsys.readouterr().out
    avatar, banner, placeholder = rows()
    assert avatar.startswith(f"{face.removesuffix('.jpg')}-was-jpg-")
    assert banner.startswith(f"{top.removesuffix('.png')}-was-png-")
    assert placeholder.startswith("data:image/webp;base64,")
    icon = banner.removesuffix("-wide.webp") + "-icon.webp"
    assert all(loads(stored) for stored in (avatar, banner, icon, face, top))
    entry = one(added(workspace, before), "workspace.banner_changed")
    assert (entry["actor_kind"], entry["actor_name"]) == ("system", "System")
    converted_at = mark(workspace)
    settings = team.admin.get("/workspace-settings", workspace).json()
    assert settings["bannerUrl"].endswith(banner)
    assert settings["bannerIconUrl"].endswith(icon)

    assert pictures_cli.main(["--convert"]) == 0
    assert rows() == (avatar, banner, placeholder)
    assert added(workspace, converted_at) == []

    assert pictures_cli.main(["--delete-originals", "--confirm-count", "2"]) == 0
    assert not loads(face) and not loads(top)
    assert all(loads(stored) for stored in (avatar, banner, icon))


def test_a_row_is_switched_only_while_it_still_holds_the_old_value(team, db):
    admin = get_admin_client()
    profiles, workspaces = picture_backfill.profiles, picture_backfill.workspaces
    workspace = team.workspace
    now = f"workspace-banners/{workspace}/now.png"
    assert db.update("workspaces", {"banner_url": now}, id=workspace).is_success

    assert not workspaces.replace_banner_url(admin, workspace, f"{now}x", "new", None)
    assert db.select("workspaces", id=workspace)[0]["banner_url"] == now
    assert workspaces.replace_banner_url(admin, workspace, now, f"{now}2", None)

    first, second = sorted((team.admin.id, team.member.id))
    for user in (first, second):
        assert db.update("profiles", {"avatar_url": f"avatars/{user}/a.png"}, id=user).is_success
    assert not profiles.replace_avatar_url(admin, first, "avatars/other.png", "new")
    behind = [row["id"] for row in profiles.list_avatars(admin, first, 1000)]
    assert first not in behind and second in behind and behind == sorted(behind)


def test_the_listing_is_read_page_by_page(team, monkeypatch):
    monkeypatch.setattr(picture_backfill, "PAGE_SIZE", 2)
    folder = team.workspace
    names = {f"{folder}/{number}.png" for number in range(5)}
    for name in names:
        put("workspace-banners", name, pictures.png(), "image/png")

    found = picture_backfill._walk(get_admin_client(), "workspace-banners", folder)

    assert {name for name, size in found if size > 0} == names
