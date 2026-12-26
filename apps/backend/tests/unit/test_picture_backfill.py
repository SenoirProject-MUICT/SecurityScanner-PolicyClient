"""The maintenance command that converts pictures uploaded before conversion on upload existed."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from policydesk_api import pictures_cli
from policydesk_api.core import audit_actor
from policydesk_api.services import picture_backfill, profile_images, workspace_images
from tests.support import pictures
from tests.support.pictures import opened, webp_chunks
from tests.unit.conftest import make_user

AVATARS = "avatars"
BANNERS = "workspace-banners"
USER = "aaaaaaaa-0000-4000-8000-000000000001"
OTHER = "aaaaaaaa-0000-4000-8000-000000000002"
WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001"


class FakeStorage:
    """An in-memory bucket store that behaves like storage3 for what the command uses."""

    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.uploads: list[tuple[str, str]] = []
        self.removed: list[tuple[str, str]] = []
        self.fail: set[tuple[str, str]] = set()  # (operation, part of the path)

    def from_(self, bucket: str) -> FakeBucket:
        return FakeBucket(self, bucket)

    def check(self, operation: str, path: str) -> None:
        if any(op == operation and part in path for op, part in self.fail):
            raise RuntimeError("storage is down")


class FakeBucket:
    def __init__(self, store: FakeStorage, bucket: str) -> None:
        self.store = store
        self.bucket = bucket

    def list(self, path: str = "", options: dict | None = None) -> list[dict]:
        self.store.check("list", path or "")
        prefix = f"{path}/" if path else ""
        entries: dict[str, dict] = {}
        for (bucket, name), data in self.store.objects.items():
            if bucket != self.bucket or not name.startswith(prefix):
                continue
            head, slash, _ = name[len(prefix) :].partition("/")
            entries[head] = (
                {"name": head, "id": None, "metadata": None}
                if slash
                else {"name": head, "id": name, "metadata": {"size": len(data)}}
            )
        start = (options or {}).get("offset", 0)
        size = (options or {}).get("limit", 100)
        return [entries[name] for name in sorted(entries)][start : start + size]

    def download(self, path: str) -> bytes:
        self.store.check("download", path)
        return self.store.objects[(self.bucket, path)]

    def upload(self, path: str, data: bytes, options: dict) -> None:
        self.store.check("upload", path)
        assert (self.bucket, path) not in self.store.objects, "copies never overwrite a file"
        self.store.objects[(self.bucket, path)] = data
        self.store.uploads.append((self.bucket, path))

    def remove(self, paths: list[str]) -> None:
        for path in paths:
            self.store.check("remove", path)
            self.store.objects.pop((self.bucket, path), None)
            self.store.removed.append((self.bucket, path))


class World:
    """Profile rows, workspace rows and stored files."""

    def __init__(self) -> None:
        self.storage = FakeStorage()
        self.admin = SimpleNamespace(storage=self.storage)
        self.avatars: dict[str, str | None] = {}
        self.banners: dict[str, str | None] = {}
        self.placeholders: dict[str, str | None] = {}
        self.actors: list[str | None] = []  # who the database would name for each switch

    def put(self, bucket: str, name: str, data: bytes) -> None:
        self.storage.objects[(bucket, name)] = data

    def avatar(self, user: str, file: str, data: bytes, *, stored: str | None = None) -> str:
        name = f"{user}/{file}"
        self.put(AVATARS, name, data)
        self.avatars[user] = stored or f"{AVATARS}/{name}"
        return name

    def banner(self, workspace: str, file: str, data: bytes, *, stored: str | None = None) -> str:
        name = f"{workspace}/{file}"
        self.put(BANNERS, name, data)
        self.banners[workspace] = stored or f"{BANNERS}/{name}"
        return name

    def names(self, bucket: str) -> set[str]:
        return {name for kept, name in self.storage.objects if kept == bucket}

    def files(self) -> dict:
        return dict(self.storage.objects)

    def stored(self, value: str) -> bytes:
        bucket, _, name = value.partition("/")
        return self.storage.objects[(bucket, name)]


def _page(rows: dict, column: str, after: str | None, limit: int) -> list[dict]:
    ids = sorted(key for key, value in rows.items() if value and (after is None or key > after))
    return [{"id": key, column: rows[key]} for key in ids[:limit]]


@pytest.fixture
def world(monkeypatch):
    world = World()
    profiles = picture_backfill.profiles
    workspaces = picture_backfill.workspaces

    def replace_avatar(_client, user_id, old, new) -> bool:
        actor = audit_actor._current.get()
        world.actors.append(actor and actor.kind)
        if world.avatars.get(user_id) != old:
            return False
        world.avatars[user_id] = new
        return True

    def replace_banner(_client, workspace_id, old, new, placeholder) -> bool:
        actor = audit_actor._current.get()
        world.actors.append(actor and actor.kind)
        if world.banners.get(workspace_id) != old:
            return False
        world.banners[workspace_id] = new
        world.placeholders[workspace_id] = placeholder
        return True

    monkeypatch.setattr(
        profiles,
        "list_avatars",
        lambda _client, after, limit: _page(world.avatars, "avatar_url", after, limit),
    )
    monkeypatch.setattr(
        workspaces,
        "list_banners",
        lambda _client, after, limit: _page(world.banners, "banner_url", after, limit),
    )
    monkeypatch.setattr(profiles, "replace_avatar_url", replace_avatar)
    monkeypatch.setattr(workspaces, "replace_banner_url", replace_banner)
    monkeypatch.setattr(
        profiles, "get_avatar_url", lambda _client, user_id: world.avatars.get(user_id)
    )
    monkeypatch.setattr(workspaces, "get_banner_url", lambda _client, key: world.banners.get(key))
    monkeypatch.setattr(pictures_cli, "get_admin_client", lambda: world.admin)
    return world


def run(capsys, *args: str) -> tuple[int, str]:
    code = pictures_cli.main(list(args))
    captured = capsys.readouterr()
    return code, captured.out + captured.err


def typed(monkeypatch, answer: str) -> list[str]:
    """What the person types at the prompt; returns the questions they were asked."""
    questions: list[str] = []

    def ask(question: str = "") -> str:
        questions.append(question)
        return answer

    monkeypatch.setattr("builtins.input", ask)
    return questions


PHOTO = pictures.phone_photo()  # JPEG with a GPS position and a turn flag
WIDE_PNG = pictures.png((1600, 600))


def old_pictures(world: World) -> tuple[str, str]:
    return world.avatar(USER, "face.jpg", PHOTO), world.banner(WORKSPACE, "top.png", WIDE_PNG)


# --- dry run ---------------------------------------------------------------------------------


@pytest.mark.parametrize("args", [(), ("--dry-run",)])
def test_a_dry_run_is_the_default_and_changes_nothing(world, capsys, args):
    face, top = old_pictures(world)
    before = world.files(), dict(world.avatars), dict(world.banners)

    code, out = run(capsys, *args)

    assert code == 0
    assert (world.files(), world.avatars, world.banners) == before
    assert not world.storage.uploads and not world.storage.removed and not world.actors
    assert face in out and top in out
    assert "To convert: 2 pictures" in out
    size = picture_backfill.readable_size(len(PHOTO) + len(WIDE_PNG))
    assert size in out


# --- convert ---------------------------------------------------------------------------------


def test_converting_switches_rows_to_clean_copies_and_keeps_the_originals(world, capsys):
    face, top = old_pictures(world)

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert not world.storage.removed
    assert world.storage.objects[(AVATARS, face)] == PHOTO
    assert world.storage.objects[(BANNERS, top)] == WIDE_PNG
    avatar = world.stored(world.avatars[USER])
    assert world.avatars[USER].startswith(f"avatars/{USER}/face-was-jpg-")
    assert opened(avatar).size == (192, 192)
    assert set(webp_chunks(avatar)) == {b"VP8 "}  # no EXIF, so no position
    wide = world.banners[WORKSPACE]
    assert wide.startswith(f"workspace-banners/{WORKSPACE}/top-was-png-")
    assert wide.endswith("-wide.webp")
    assert opened(world.stored(wide)).size == (1200, 450)
    icon = wide.removesuffix("-wide.webp") + "-icon.webp"
    assert opened(world.stored(icon)).size == (192, 192)
    assert world.placeholders[WORKSPACE].startswith("data:image/webp;base64,")
    assert world.actors == ["system", "system"]  # the audit log names the system, not a person
    assert "Converted: 2 pictures" in out


def test_a_transparent_banner_is_converted_without_a_placeholder(world, capsys):
    world.banner(WORKSPACE, "clear.png", pictures.png((900, 300), (0, 0, 0, 0), "RGBA"))

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert opened(world.stored(world.banners[WORKSPACE])).mode == "RGBA"
    assert world.placeholders[WORKSPACE] is None


def test_running_again_converts_nothing_twice(world, capsys):
    old_pictures(world)
    run(capsys, "--convert")
    after_first = world.files(), dict(world.avatars), dict(world.banners)
    world.storage.uploads.clear()

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert not world.storage.uploads and not world.storage.removed
    assert (world.files(), world.avatars, world.banners) == after_first
    assert "Already converted: 2 pictures" in out


def test_old_full_address_rows_and_bucket_paths_are_both_converted(world, capsys):
    name = f"{USER}/face.png"
    address = f"http://old-host.invalid:54321/storage/v1/object/public/avatars/{name}?"
    world.avatar(USER, "face.png", pictures.png(), stored=address)
    world.avatar(OTHER, "face.png", pictures.png())

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert world.avatars[USER].startswith(f"avatars/{USER}/face-was-png-")
    assert world.avatars[OTHER].startswith(f"avatars/{OTHER}/face-was-png-")


def test_what_is_not_ours_is_left_alone(world, capsys):
    github = "https://avatars.githubusercontent.com/u/1?v=4"
    foreign = f"avatars/{OTHER}/theirs.png"
    world.put(AVATARS, f"{OTHER}/theirs.png", pictures.png())
    world.avatars[USER] = github
    world.avatars["aaaaaaaa-0000-4000-8000-000000000003"] = foreign  # another owner's folder
    world.put(AVATARS, "stray.txt", b"note")
    before = world.files()

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert world.files() == before
    assert world.avatars[USER] == github
    assert "GitHub picture" in out
    assert "githubusercontent.com/u/1" not in out  # a stored value is never printed

    code, out = run(capsys, "--dry-run")
    assert "Files no row uses, left alone: 1" in out and "avatars/stray.txt" in out


def test_a_modern_webp_profile_picture_is_left_as_it_is(world, capsys):
    world.avatar(USER, "new.webp", pictures.webp((192, 192)))

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert not world.storage.uploads
    assert "Already converted: 1 picture" in out


def test_an_old_webp_profile_picture_with_metadata_is_converted(world, capsys):
    data = pictures.save(opened(pictures.webp((192, 192))), "WEBP", exif=opened(PHOTO).getexif())
    world.avatar(USER, "old.webp", data)

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert b"EXIF" not in webp_chunks(world.stored(world.avatars[USER]))


def test_missing_and_broken_files_are_listed_and_their_rows_kept(world, capsys):
    world.avatars[USER] = f"avatars/{USER}/gone.png"
    broken = world.banner(WORKSPACE, "broken.png", b"\x89PNG\r\n\x1a\n not really")
    world.avatar(OTHER, "fine.png", pictures.png())
    before = world.avatars[USER], world.banners[WORKSPACE]

    code, out = run(capsys, "--convert")

    assert code == 1
    assert (world.avatars[USER], world.banners[WORKSPACE]) == before
    assert (BANNERS, broken) in world.storage.objects and not world.storage.removed
    assert "Missing file: 1" in out and "gone.png" in out
    assert "could not be read" in out and "broken.png" in out
    assert world.avatars[OTHER].startswith(f"avatars/{OTHER}/fine-was-png-")


def test_a_picture_replaced_during_the_run_stays(world, capsys, monkeypatch):
    face, top = old_pictures(world)
    download = FakeBucket.download

    def replaced_meanwhile(bucket, path):
        data = download(bucket, path)
        if path == face:  # The person uploads a new picture while this one is being converted.
            world.avatars[USER] = f"avatars/{USER}/newer.webp"
        if path == top:
            world.banners[WORKSPACE] = None  # The owner removes the banner.
        return data

    monkeypatch.setattr(FakeBucket, "download", replaced_meanwhile)

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert world.avatars[USER] == f"avatars/{USER}/newer.webp"
    assert world.banners[WORKSPACE] is None
    assert world.names(AVATARS) == {face} and world.names(BANNERS) == {top}
    assert "Changed during the run: 2" in out


@pytest.mark.parametrize(
    "operation, part",
    [("upload", "-icon.webp"), ("upload", "-wide.webp"), ("download", "-icon.webp")],
)
def test_a_storage_failure_half_way_keeps_the_original_in_use_and_can_be_retried(
    world, capsys, operation, part
):
    face, top = old_pictures(world)
    world.storage.fail.add((operation, part))

    code, out = run(capsys, "--convert")

    assert code == 1
    assert world.banners[WORKSPACE] == f"workspace-banners/{top}"
    assert world.names(BANNERS) == {top}  # no half-saved copies
    assert world.avatars[USER] != f"avatars/{face}"  # the other picture still went through
    assert "Failed: 1" in out and top in out

    world.storage.fail.clear()
    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert world.banners[WORKSPACE].endswith("-wide.webp")


def test_a_copy_that_reads_back_wrong_is_not_used(world, capsys, monkeypatch):
    face = world.avatar(USER, "face.png", pictures.png())
    download = FakeBucket.download

    def cut_short(bucket, path):
        data = download(bucket, path)
        return data if path == face else data[:-10]

    monkeypatch.setattr(FakeBucket, "download", cut_short)

    code, out = run(capsys, "--convert")

    assert code == 1
    assert world.avatars[USER] == f"avatars/{face}"
    assert world.names(AVATARS) == {face}


def test_a_switch_whose_answer_is_lost_keeps_the_copies(world, capsys, monkeypatch):
    face = world.avatar(USER, "face.png", pictures.png())
    replace = picture_backfill.profiles.replace_avatar_url

    def done_but_no_answer(*args):
        replace(*args)
        raise RuntimeError("connection reset")

    monkeypatch.setattr(picture_backfill.profiles, "replace_avatar_url", done_but_no_answer)

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert world.stored(world.avatars[USER])
    assert not world.storage.removed
    assert (AVATARS, face) in world.storage.objects


def test_stopping_half_way_and_running_again_finishes_the_job(world, capsys, monkeypatch):
    face = world.avatar(USER, "face.png", pictures.png())
    replace = picture_backfill.profiles.replace_avatar_url

    def stopped(*args):
        raise KeyboardInterrupt

    monkeypatch.setattr(picture_backfill.profiles, "replace_avatar_url", stopped)
    code, out = run(capsys, "--convert")
    assert code == 130 and "Stopped" in out
    assert world.avatars[USER] == f"avatars/{face}"

    monkeypatch.setattr(picture_backfill.profiles, "replace_avatar_url", replace)
    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert world.avatars[USER].startswith(f"avatars/{USER}/face-was-png-")


def test_every_page_of_rows_and_files_is_handled(world, capsys, monkeypatch):
    monkeypatch.setattr(picture_backfill, "PAGE_SIZE", 2)
    users = [f"aaaaaaaa-0000-4000-8000-{number:012d}" for number in range(5)]
    for user in users:
        world.avatar(user, "face.png", pictures.png())

    code, out = run(capsys, "--convert")

    assert code == 0, out
    assert all("-was-png-" in world.avatars[user] for user in users)


# --- deleting originals ----------------------------------------------------------------------


def converted(world: World, capsys) -> tuple[str, str]:
    originals = old_pictures(world)
    code, out = run(capsys, "--convert")
    assert code == 0, out
    return originals


@pytest.mark.parametrize("args", [(), ("--dry-run",), ("--convert",)])
def test_no_other_mode_deletes_an_original(world, capsys, monkeypatch, args):
    face, top = converted(world, capsys)
    questions = typed(monkeypatch, "2")

    code, out = run(capsys, *args)

    assert code == 0, out
    assert not world.storage.removed and not questions
    assert face in world.names(AVATARS) and top in world.names(BANNERS)


def test_originals_are_deleted_once_the_number_of_files_is_typed(world, capsys, monkeypatch):
    face, top = converted(world, capsys)
    kept = world.names(AVATARS) - {face}, world.names(BANNERS) - {top}
    questions = typed(monkeypatch, "2")

    code, out = run(capsys, "--delete-originals")

    assert code == 0, out
    assert sorted(world.storage.removed) == [(AVATARS, face), (BANNERS, top)]
    assert (world.names(AVATARS), world.names(BANNERS)) == kept
    assert len(questions) == 1
    assert "cannot be undone" in out and "backup" in out
    assert "Deleted: 2 files" in out


@pytest.mark.parametrize("answer", ["", "yes", "1", "3", "two"])
def test_anything_else_than_the_number_deletes_nothing(world, capsys, monkeypatch, answer):
    converted(world, capsys)
    typed(monkeypatch, answer)

    code, out = run(capsys, "--delete-originals")

    assert code == 1 and "Nothing was deleted" in out
    assert not world.storage.removed


def test_without_anyone_to_answer_nothing_is_deleted(world, capsys, monkeypatch):
    converted(world, capsys)

    def nobody(question: str = "") -> str:
        raise EOFError

    monkeypatch.setattr("builtins.input", nobody)

    code, out = run(capsys, "--delete-originals")

    assert code == 1 and "Nothing was deleted" in out
    assert not world.storage.removed


@pytest.mark.parametrize("number, deleted", [("2", 2), ("1", 0)])
def test_the_number_can_be_given_as_a_flag(world, capsys, monkeypatch, number, deleted):
    converted(world, capsys)
    questions = typed(monkeypatch, "2")

    code, out = run(capsys, "--delete-originals", "--confirm-count", number)

    assert code == (0 if deleted else 1), out
    assert len(world.storage.removed) == deleted and not questions


def test_the_confirmation_flag_alone_does_not_delete(world, capsys):
    converted(world, capsys)

    with pytest.raises(SystemExit):
        pictures_cli.main(["--convert", "--confirm-count", "2"])
    with pytest.raises(SystemExit):
        pictures_cli.main(["--confirm-count", "2"])

    assert not world.storage.removed


def test_an_original_is_kept_when_a_row_uses_it_or_its_copy_does_not_check_out(world, capsys):
    face, top = converted(world, capsys)
    world.banners[WORKSPACE] = f"workspace-banners/{top}"  # someone points the row back
    copy = world.avatars[USER].removeprefix("avatars/")
    world.put(AVATARS, copy, b"damaged")
    lone = f"{OTHER}/never-converted.png"
    world.put(AVATARS, lone, pictures.png())

    code, out = run(capsys, "--delete-originals", "--confirm-count", "0")

    assert code == 0, out
    assert not world.storage.removed
    assert {face, lone} <= world.names(AVATARS) and top in world.names(BANNERS)
    assert "No original can be deleted" in out
    assert face in out and lone in out


def test_a_banner_original_is_kept_when_one_of_its_two_copies_is_gone(world, capsys):
    face, top = converted(world, capsys)
    icon = world.banners[WORKSPACE].removeprefix("workspace-banners/").replace("-wide", "-icon")
    del world.storage.objects[(BANNERS, icon)]

    code, out = run(capsys, "--delete-originals", "--confirm-count", "1")

    assert code == 0, out
    assert world.storage.removed == [(AVATARS, face)]
    assert top in world.names(BANNERS)


def test_what_changes_while_the_question_is_open_is_respected(world, capsys, monkeypatch):
    face, top = converted(world, capsys)

    def answer(question: str = "") -> str:
        world.banners[WORKSPACE] = f"workspace-banners/{top}"
        return "2"

    monkeypatch.setattr("builtins.input", answer)

    code, out = run(capsys, "--delete-originals")

    assert code == 0, out
    assert world.storage.removed == [(AVATARS, face)]


def test_a_removal_that_fails_is_listed_and_can_be_retried(world, capsys):
    face, top = converted(world, capsys)
    world.storage.fail.add(("remove", "face.jpg"))

    code, out = run(capsys, "--delete-originals", "--confirm-count", "2")

    assert code == 1 and "Failed: 1" in out
    assert world.storage.removed == [(BANNERS, top)]

    world.storage.fail.clear()
    code, out = run(capsys, "--delete-originals", "--confirm-count", "1")
    assert code == 0, out
    assert world.storage.removed == [(BANNERS, top), (AVATARS, face)]


def test_a_listing_that_fails_stops_the_run_before_anything_happens(world, capsys):
    old_pictures(world)
    world.storage.fail.add(("list", WORKSPACE))

    code, out = run(capsys, "--convert")

    assert code == 1 and "Nothing was changed" in out
    assert not world.storage.uploads and not world.storage.removed


# --- the app, after the conversion -----------------------------------------------------------


@pytest.fixture
def app_services(world, monkeypatch):
    for module in (profile_images, workspace_images):
        monkeypatch.setattr(module, "get_admin_client", lambda: world.admin)
    monkeypatch.setattr(workspace_images, "require_owner", lambda *args: None)
    monkeypatch.setattr(
        profile_images.repository,
        "clear_avatar_url",
        lambda _client, user_id: world.avatars.__setitem__(user_id, None),
    )
    monkeypatch.setattr(
        workspace_images.repository,
        "clear_banner_url",
        lambda _client, workspace_id: world.banners.__setitem__(workspace_id, None),
    )


def test_removing_a_converted_picture_removes_the_original_too(world, capsys, app_services):
    converted(world, capsys)

    profile_images.delete_avatar(make_user(USER))
    workspace_images.delete_banner(make_user(USER), WORKSPACE)

    assert world.names(AVATARS) == set() and world.names(BANNERS) == set()


def test_replacing_a_converted_picture_removes_the_original_too(
    world, capsys, app_services, monkeypatch
):
    face, top = converted(world, capsys)
    monkeypatch.setattr(
        profile_images.repository,
        "set_avatar_url",
        lambda _client, user_id, url: world.avatars.__setitem__(user_id, url),
    )
    monkeypatch.setattr(
        workspace_images.repository,
        "set_banner_url",
        lambda _client, workspace_id, url, _placeholder: world.banners.__setitem__(
            workspace_id, url
        ),
    )

    profile_images.upload_avatar(make_user(USER), PHOTO)
    workspace_images.upload_banner(make_user(USER), WORKSPACE, PHOTO)

    assert world.names(AVATARS) == {world.avatars[USER].removeprefix("avatars/")}
    assert face not in world.names(AVATARS) and top not in world.names(BANNERS)
    assert len(world.names(BANNERS)) == 2
