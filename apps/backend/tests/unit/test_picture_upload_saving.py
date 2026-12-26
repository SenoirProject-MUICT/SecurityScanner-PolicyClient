"""Saving a converted picture: only the copies, all or nothing, and no files left behind."""

import base64
import threading

import pytest
from fastapi import HTTPException

from policydesk_api.core.picture_links import banner_fields
from policydesk_api.services import profile_images, workspace_images
from tests.support import pictures
from tests.support.pictures import opened
from tests.unit.test_image_upload_rules import (  # noqa: F401 - fixtures
    WORKSPACE,
    banner_rows,
    make_user,
    profile_rows,
    storage,
)

PHOTO = pictures.phone_photo()


@pytest.fixture(autouse=True)
def owner(monkeypatch):
    monkeypatch.setattr(workspace_images, "require_owner", lambda *args: None)


def names(storage) -> list[str]:  # noqa: F811
    return [path for _, path, *_ in storage.uploads]


def removed(storage) -> list[str]:  # noqa: F811
    return [path for _, path in storage.removed]


def test_only_converted_copies_of_a_profile_picture_are_saved(storage, profile_rows):  # noqa: F811
    profile_images.upload_avatar(make_user(), PHOTO)

    ((bucket, path, data, options),) = storage.uploads
    assert bucket == "avatars" and path.endswith(".webp")
    assert data != PHOTO and opened(data).size == (192, 192)
    assert options["content-type"] == "image/webp"
    assert profile_rows["user-1"] == f"avatars/{path}"


def test_a_banner_saves_both_copies_and_answers_with_all_three_fields(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    result = workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)

    wide, icon = names(storage)
    assert wide.startswith(f"{WORKSPACE}/") and wide.endswith("-wide.webp")
    assert icon == wide.removesuffix("-wide.webp") + "-icon.webp"
    assert [options["content-type"] for *_, options in storage.uploads] == ["image/webp"] * 2
    assert all(data != PHOTO for _, _, data, _ in storage.uploads)
    row = banner_rows[WORKSPACE]
    assert row.url == f"workspace-banners/{wide}"
    assert result["bannerUrl"].endswith(f"/workspace-banners/{wide}")
    assert result["bannerIconUrl"].endswith(f"/workspace-banners/{icon}")
    assert result["bannerPlaceholder"] == row.placeholder
    assert row.placeholder.startswith("data:image/webp;base64,")


def test_replacing_or_deleting_a_converted_banner_removes_both_copies(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
    first = names(storage)
    workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
    second = names(storage)[2:]
    assert removed(storage) == first

    result = workspace_images.delete_banner(make_user(), WORKSPACE)

    assert removed(storage) == first + second
    assert result == {"bannerUrl": None, "bannerIconUrl": None, "bannerPlaceholder": None}
    assert banner_rows[WORKSPACE] == (None, None)


def test_a_banner_from_before_conversion_has_no_square_copy_or_placeholder():
    stale = "data:image/webp;base64,AAAA"
    fields = banner_fields(WORKSPACE, f"workspace-banners/{WORKSPACE}/abc.webp", stale)
    assert fields["bannerUrl"].endswith(f"/workspace-banners/{WORKSPACE}/abc.webp")
    assert fields["bannerIconUrl"] is None
    assert fields["bannerPlaceholder"] is None


@pytest.mark.parametrize(
    "data", [b"\x89PNG\r\n\x1a\n" + b"0" * 64, pictures.png_claiming(9000, 9000)]
)
def test_a_picture_that_cannot_be_converted_saves_nothing_and_keeps_the_current_one(
    storage,  # noqa: F811
    profile_rows,  # noqa: F811
    banner_rows,  # noqa: F811
    data,
):
    profile_images.upload_avatar(make_user(), PHOTO)
    workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
    before = (profile_rows["user-1"], banner_rows[WORKSPACE], list(storage.uploads))

    with pytest.raises(HTTPException):
        profile_images.upload_avatar(make_user(), data)
    with pytest.raises(HTTPException):
        workspace_images.upload_banner(make_user(), WORKSPACE, data)

    assert (profile_rows["user-1"], banner_rows[WORKSPACE], storage.uploads) == before
    assert storage.removed == []


def test_when_the_square_copy_cannot_be_stored_the_wide_one_is_removed_too(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
    current, kept = banner_rows[WORKSPACE], list(storage.uploads)
    real = storage.upload

    def upload(path, data, options):
        if path.endswith("-icon.webp"):
            raise RuntimeError("storage is down")
        return real(path, data, options)

    storage.upload = upload

    with pytest.raises(HTTPException) as error:
        workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)

    assert error.value.status_code == 502
    assert banner_rows[WORKSPACE] == current
    new_wide = names(storage)[len(kept)]
    assert new_wide in removed(storage)
    assert current.url.removeprefix("workspace-banners/") not in removed(storage)


@pytest.mark.parametrize("kind", ["avatar", "banner"])
def test_when_the_row_cannot_be_written_the_new_copies_are_removed(
    monkeypatch,
    storage,  # noqa: F811
    profile_rows,  # noqa: F811
    banner_rows,  # noqa: F811
    kind,
):
    def fail(*_args):
        raise RuntimeError("database is down")

    if kind == "avatar":
        monkeypatch.setattr(profile_images.repository, "set_avatar_url", fail)
        upload = lambda: profile_images.upload_avatar(make_user(), PHOTO)  # noqa: E731
    else:
        monkeypatch.setattr(workspace_images.repository, "set_banner_url", fail)
        upload = lambda: workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)  # noqa: E731

    with pytest.raises(RuntimeError):
        upload()

    assert sorted(removed(storage)) == sorted(names(storage))


def test_a_write_that_reported_failure_but_happened_keeps_the_files(
    monkeypatch,
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    real = workspace_images.repository.set_banner_url

    def write_then_time_out(*args):
        real(*args)
        raise TimeoutError("the answer was lost")

    monkeypatch.setattr(workspace_images.repository, "set_banner_url", write_then_time_out)

    with pytest.raises(TimeoutError):
        workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)

    assert storage.removed == []


def test_an_owner_who_stops_being_one_during_the_upload_changes_nothing(
    monkeypatch,
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
    current, kept = banner_rows[WORKSPACE], len(storage.uploads)
    checks = []

    def owner_only_at_first(*_args):
        checks.append(1)
        if len(checks) > 1:
            raise HTTPException(status_code=403, detail="Only the workspace owner can.")

    monkeypatch.setattr(workspace_images, "require_owner", owner_only_at_first)

    with pytest.raises(HTTPException) as error:
        workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)

    assert error.value.status_code == 403
    assert banner_rows[WORKSPACE] == current
    assert sorted(removed(storage)) == sorted(names(storage)[kept:])


def test_two_banner_uploads_at_once_leave_one_picture_and_no_orphans(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
    monkeypatch,
):
    # Hold each upload between storing its files and switching the row, so they overlap there.
    both_stored = threading.Barrier(2, timeout=20)
    real = storage.upload

    def upload(path, data, options):
        real(path, data, options)
        if path.endswith("-icon.webp"):
            both_stored.wait()

    storage.upload = upload
    errors = []

    def go():
        try:
            workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
        except Exception as error:  # surfaced below
            errors.append(error)

    threads = [threading.Thread(target=go) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    current = banner_rows[WORKSPACE].url.removeprefix("workspace-banners/")
    live = {current, current.replace("-wide.webp", "-icon.webp")}
    assert set(names(storage)) - set(removed(storage)) == live
    assert len(names(storage)) == 4


# The optional small picture (`icon`): the square is made from it, everything else from `file`.

WIDE_FILE = pictures.png((600, 200), pictures.BLUE)
ICON_FILE = pictures.png((300, 300), pictures.RED)


def stored(storage, suffix: str) -> bytes:  # noqa: F811
    return [data for _, path, data, _ in storage.uploads if path.endswith(suffix)][-1]


def test_with_a_small_picture_the_square_comes_from_it_and_the_rest_from_the_file(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    result = workspace_images.upload_banner(make_user(), WORKSPACE, WIDE_FILE, icon=ICON_FILE)

    wide = opened(stored(storage, "-wide.webp")).convert("RGB")
    square = opened(stored(storage, "-icon.webp")).convert("RGB")
    assert wide.size == (600, 200) and square.size == (192, 192)
    assert pictures.close_to(wide.getpixel((300, 100)), pictures.BLUE)
    assert pictures.close_to(square.getpixel((96, 96)), pictures.RED)
    assert len(storage.uploads) == 2
    row = banner_rows[WORKSPACE]
    assert result["bannerPlaceholder"] == row.placeholder
    placeholder = base64.b64decode(row.placeholder.partition(",")[2])
    assert pictures.close_to(opened(placeholder).convert("RGB").getpixel((8, 2)), pictures.BLUE)


def test_without_a_small_picture_the_square_still_comes_from_the_middle_of_the_file(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    workspace_images.upload_banner(make_user(), WORKSPACE, WIDE_FILE)

    square = opened(stored(storage, "-icon.webp")).convert("RGB")
    assert pictures.close_to(square.getpixel((96, 96)), pictures.BLUE)


def test_a_transparent_small_picture_stays_transparent_and_the_banner_keeps_its_placeholder(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    clear = pictures.png((300, 300), (*pictures.RED, 0), "RGBA")

    result = workspace_images.upload_banner(make_user(), WORKSPACE, WIDE_FILE, icon=clear)

    assert opened(stored(storage, "-icon.webp")).getpixel((96, 96))[3] == 0
    assert result["bannerPlaceholder"] is not None


GOOD = "GOOD"
BAD_PAIRS = [
    (GOOD, b"just text", "Small workspace banner must be a PNG, JPEG, or WebP image."),
    (GOOD, b"", "The selected file for the small workspace banner is empty."),
    (GOOD, b"\x89PNG\r\n\x1a\n" + b"0" * 64, "Small workspace banner could not be read."),
    (GOOD, pictures.png_claiming(9000, 9000), "Small workspace banner has too many pixels."),
    (b"just text", GOOD, "Workspace banner must be a PNG, JPEG, or WebP image."),
    (b"", GOOD, "The selected file for the workspace banner is empty."),
    (b"\x89PNG\r\n\x1a\n" + b"0" * 64, GOOD, "Workspace banner could not be read."),
    (pictures.png_claiming(9000, 9000), GOOD, "Workspace banner has too many pixels."),
]


@pytest.mark.parametrize("file,icon,message", BAD_PAIRS)
def test_one_bad_picture_saves_nothing_keeps_the_current_one_and_is_named(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
    file,
    icon,
    message,
):
    workspace_images.upload_banner(make_user(), WORKSPACE, PHOTO)
    before = (banner_rows[WORKSPACE], list(storage.uploads))

    with pytest.raises(HTTPException) as error:
        workspace_images.upload_banner(
            make_user(),
            WORKSPACE,
            WIDE_FILE if file == GOOD else file,
            icon=ICON_FILE if icon == GOOD else icon,
        )

    assert error.value.status_code == 422
    assert error.value.detail.startswith(message)
    assert (banner_rows[WORKSPACE], storage.uploads) == before
    assert storage.removed == []


def test_an_owner_who_stops_being_one_while_two_pictures_convert_changes_nothing(
    monkeypatch,
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    checks = []

    def owner_only_at_first(*_args):
        checks.append(1)
        if len(checks) > 1:
            raise HTTPException(status_code=403, detail="Only the workspace owner can.")

    monkeypatch.setattr(workspace_images, "require_owner", owner_only_at_first)

    with pytest.raises(HTTPException) as error:
        workspace_images.upload_banner(make_user(), WORKSPACE, WIDE_FILE, icon=ICON_FILE)

    assert error.value.status_code == 403
    assert banner_rows.get(WORKSPACE, (None, None))[0] is None
    assert sorted(removed(storage)) == sorted(names(storage))


def test_two_uploads_with_small_pictures_at_once_leave_one_banner_and_no_orphans(
    storage,  # noqa: F811
    banner_rows,  # noqa: F811
):
    errors = []

    def go():
        try:
            workspace_images.upload_banner(make_user(), WORKSPACE, WIDE_FILE, icon=ICON_FILE)
        except Exception as error:  # surfaced below
            errors.append(error)

    threads = [threading.Thread(target=go) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    current = banner_rows[WORKSPACE].url.removeprefix("workspace-banners/")
    live = {current, current.replace("-wide.webp", "-icon.webp")}
    assert set(names(storage)) - set(removed(storage)) == live
    assert len(names(storage)) == 4
