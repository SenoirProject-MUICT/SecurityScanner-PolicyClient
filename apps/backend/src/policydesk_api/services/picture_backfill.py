"""Converts the pictures stored before uploads were converted, and later removes their originals.

Run through `pictures_cli`. It works next to a running API, so nothing here relies on the API's
own lock: a row is switched with a conditional update, and every attempt saves its copies under
names of its own, which it alone may remove again.
"""

import io
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from PIL import Image

from policydesk_api.core import picture_worker
from policydesk_api.core.audit_actor import actor_scope
from policydesk_api.core.picture_conversion import convert_avatar, convert_banner
from policydesk_api.core.picture_links import (
    AVATAR_BUCKET,
    BANNER_BUCKET,
    copy_names,
    object_name,
    original_of,
    stored_value,
)
from policydesk_api.repositories import profiles, workspaces
from policydesk_api.services import picture_storage

PAGE_SIZE = 500
KINDS = {AVATAR_BUCKET: "profile picture", BANNER_BUCKET: "workspace banner"}
_OWNERS = {AVATAR_BUCKET: "profile", BANNER_BUCKET: "workspace"}
_ORIGINALS = (".png", ".jpg", ".jpeg", ".webp")
# A WebP copy holds pixels only. Anything else (EXIF, XMP, a colour profile, frames) is not one.
_PIXEL_CHUNKS = {b"VP8 ", b"VP8L", b"VP8X", b"ALPH"}
_METADATA_FLAGS = 0x20 | 0x08 | 0x04 | 0x02  # colour profile, EXIF, XMP, animation
_GITHUB_PICTURES = "https://avatars.githubusercontent.com/"


class Failed(Exception):
    """This one picture could not be dealt with; the message says why."""


@dataclass(frozen=True)
class Stored:
    """A file in one of the picture buckets."""

    bucket: str
    name: str
    size: int

    @property
    def path(self) -> str:
        return f"{self.bucket}/{self.name}"


@dataclass(frozen=True)
class Row:
    bucket: str
    owner: str
    value: str

    @property
    def who(self) -> str:
        return f"{_OWNERS[self.bucket]} {self.owner}"


@dataclass(frozen=True)
class Picture:
    """A row whose file still has to be converted."""

    row: Row
    file: Stored


@dataclass
class Plan:
    convert: list[Picture] = field(default_factory=list)
    done: list[str] = field(default_factory=list)
    not_ours: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)


@dataclass
class Cleanup:
    """Which files no row uses: originals that may go, and the ones that are left alone."""

    deletable: list[Stored] = field(default_factory=list)
    left_alone: list[Stored] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class Scan:
    rows: list[Row]
    files: dict[str, dict[str, int]]  # bucket -> file name -> size

    def in_use(self) -> set[str]:
        """`bucket/name` of every file a row names, whoever's row it is, so none is removed."""
        used = set()
        for row in self.rows:
            for bucket in KINDS:
                _, found, name = row.value.partition(f"{bucket}/")
                if found:
                    name = name.partition("?")[0]
                    used.add(f"{bucket}/{name}")
                    if name.endswith("-wide.webp"):
                        used.add(f"{bucket}/{name.removesuffix('-wide.webp')}-icon.webp")
        return used


def scan(admin: Any) -> Scan:
    """Every row with a picture, then every stored file. Raises if either cannot be read in full."""
    sources = (
        (AVATAR_BUCKET, profiles.list_avatars, "avatar_url"),
        (BANNER_BUCKET, workspaces.list_banners, "banner_url"),
    )
    rows: list[Row] = []
    for bucket, page, column in sources:
        after = None
        while found := page(admin, after, PAGE_SIZE):
            rows.extend(Row(bucket, row["id"], row[column]) for row in found if row[column])
            after = found[-1]["id"]
    return Scan(rows, {bucket: dict(_walk(admin, bucket, "")) for bucket in KINDS})


def _walk(admin: Any, bucket: str, folder: str) -> Iterator[tuple[str, int]]:
    offset = 0
    while True:
        options = {"limit": PAGE_SIZE, "offset": offset}
        entries = admin.storage.from_(bucket).list(folder, options)
        if not entries:
            return
        offset += len(entries)
        for entry in entries:
            name = f"{folder}/{entry['name']}" if folder else entry["name"]
            if entry.get("id") is None:  # a folder
                yield from _walk(admin, bucket, name)
            else:
                yield name, (entry.get("metadata") or {}).get("size", 0)


def plan(admin: Any, found: Scan) -> Plan:
    result = Plan()
    for row in found.rows:
        name = object_name(row.bucket, row.owner, row.value)
        if name is None:
            github = row.value.startswith(_GITHUB_PICTURES)
            why = "GitHub picture" if github else "not a Zentra picture address"
            result.not_ours.append(f"{row.who}: {why}")
            continue
        files = found.files[row.bucket]
        path = f"{row.bucket}/{name}"
        if name not in files:
            result.missing.append(f"{row.who}: {path}")
        elif row.bucket == BANNER_BUCKET and name.endswith("-wide.webp"):
            if name.removesuffix("-wide.webp") + "-icon.webp" in files:
                result.done.append(path)
            else:
                result.missing.append(f"{row.who}: the small copy of {path}")
        elif original_of(name):
            result.done.append(path)
        else:
            try:
                if _meets_the_rules(admin, row.bucket, name):
                    result.done.append(path)
                else:
                    result.convert.append(Picture(row, Stored(row.bucket, name, files[name])))
            except Exception as error:
                result.failed.append(f"{path}: could not be read ({type(error).__name__})")
    return result


def _meets_the_rules(admin: Any, bucket: str, name: str) -> bool:
    """A profile picture uploaded since conversion has no mark in its name; its content tells."""
    if bucket != AVATAR_BUCKET or not name.endswith(".webp"):
        return False
    return problem_with(admin.storage.from_(bucket).download(name), "avatar") is None


def problem_with(data: bytes, kind: str) -> str | None:
    """Why `data` is not a finished "avatar", "icon" or "wide" copy, or None when it is one."""
    try:
        if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            return "is not a WebP picture"
        if int.from_bytes(data[4:8], "little") + 8 != len(data):
            return "is cut short or has something behind it"
        offset, chunks = 12, set()
        while offset + 8 <= len(data):
            length = int.from_bytes(data[offset + 4 : offset + 8], "little")
            chunks.add(data[offset : offset + 4])
            offset += 8 + length + (length & 1)
        flags = data[20] if data[12:16] == b"VP8X" else 0
        if not chunks <= _PIXEL_CHUNKS or flags & _METADATA_FLAGS:
            return "carries metadata"
        # The size comes from the header, before anything is decoded.
        width, height = picture_worker._webp_size(data)
        if kind == "wide":
            narrowest = picture_worker.NARROWEST * height - 3
            widest = picture_worker.WIDEST * height + 3
            fits = width <= picture_worker.WIDE and narrowest <= width <= widest
        else:
            fits = width == height <= picture_worker.SQUARE
        if not fits:
            return "has the wrong size"
        Image.open(io.BytesIO(data), formats=["WEBP"]).load()
    except Exception:
        return "does not open"
    return None


def convert_one(admin: Any, picture: Picture, run_id: str) -> bool:
    """Convert, save, check, then switch the row. False when the row changed meanwhile.

    The original is never touched. On any failure the row keeps naming it.
    """
    row, original = picture.row, picture.file
    data = _step("could not be downloaded", _download, admin, row.bucket, original.name)
    names = copy_names(row.bucket, original.name, uuid4().hex[:8])
    copies, placeholder = _copies(row.bucket, data)
    files = dict(zip(names, copies, strict=True))
    _step(
        "its copies could not be stored",
        picture_storage.store,
        admin,
        row.bucket,
        files,
        label=KINDS[row.bucket],
    )
    try:
        for name, sent in files.items():
            kept = _step("a copy could not be read back", _download, admin, row.bucket, name)
            kind = "icon" if name.endswith("-icon.webp") else None
            kind = kind or ("wide" if row.bucket == BANNER_BUCKET else "avatar")
            if problem := ("is not what was sent" if kept != sent else problem_with(kept, kind)):
                raise Failed(f"a saved copy {problem}")
    except Exception:
        picture_storage.remove(admin, row.bucket, names)
        raise
    return _switch(admin, row, names, placeholder, run_id)


def _download(admin: Any, bucket: str, name: str) -> bytes:
    return admin.storage.from_(bucket).download(name)


def _step(failure: str, action: Callable, *args: Any, **kwargs: Any) -> Any:
    try:
        return action(*args, **kwargs)
    except HTTPException as error:  # Already logged with its cause where it was raised.
        raise Failed(failure) from error
    except Exception as error:
        raise Failed(f"{failure} ({type(error).__name__})") from error


def _copies(bucket: str, data: bytes) -> tuple[list[bytes], str | None]:
    label = f"The {KINDS[bucket]}"
    try:
        if bucket == AVATAR_BUCKET:
            return [convert_avatar(data, label=label)], None
        banner = convert_banner(data, label=label)
    except HTTPException as refused:
        raise Failed(str(refused.detail)) from refused
    return [banner.wide, banner.icon], banner.placeholder


def _switch(admin: Any, row: Row, names: list[str], placeholder: str | None, run_id: str) -> bool:
    new = stored_value(row.bucket, names[0])
    try:
        # The audit log names the system for this, never a person.
        with actor_scope(run_id, "system"):
            if row.bucket == AVATAR_BUCKET:
                switched = profiles.replace_avatar_url(admin, row.owner, row.value, new)
            else:
                switched = workspaces.replace_banner_url(
                    admin, row.owner, row.value, new, placeholder
                )
    except Exception as error:
        # The change may have been made with only its answer lost: never remove a picture in use.
        current = _step("the row could not be updated or read", _current, admin, row)
        if current == new:
            return True
        picture_storage.remove(admin, row.bucket, names)
        raise Failed(f"the row could not be updated ({type(error).__name__})") from error
    if not switched:
        picture_storage.remove(admin, row.bucket, names)
    return switched


def _current(admin: Any, row: Row) -> str | None:
    if row.bucket == AVATAR_BUCKET:
        return profiles.get_avatar_url(admin, row.owner)
    return workspaces.get_banner_url(admin, row.owner)


def find_cleanup(admin: Any, found: Scan) -> Cleanup:
    """Sort the files no row uses. An original may go only when copies made from it check out."""
    result = Cleanup()
    used = found.in_use()
    for bucket, files in found.files.items():
        copies: dict[str, set[str]] = {}  # original -> the names of the copies made from it
        for name in files:
            if original := original_of(name):
                copies.setdefault(original, set()).add(name)
        for name, size in sorted(files.items()):
            file = Stored(bucket, name, size)
            if file.path in used:
                continue
            if not name.endswith(_ORIGINALS) or name not in copies:
                result.left_alone.append(file)
                continue
            try:
                checked = _has_good_copies(admin, bucket, copies[name], files, used)
            except Exception as error:
                result.failed.append(
                    f"{file.path}: its copies could not be checked ({type(error).__name__})"
                )
                continue
            (result.deletable if checked else result.left_alone).append(file)
    return result


def _has_good_copies(
    admin: Any, bucket: str, copies: set[str], files: dict[str, int], used: set[str]
) -> bool:
    """Whether a complete set of copies checks out; the set a row uses, when one does."""
    main = "-wide.webp" if bucket == BANNER_BUCKET else ".webp"
    stored = [name for name in copies if name.endswith(main) and not name.endswith("-icon.webp")]
    in_use = [name for name in stored if f"{bucket}/{name}" in used]
    for name in in_use or stored:
        if bucket == BANNER_BUCKET:
            parts = {name: "wide", name.removesuffix(main) + "-icon.webp": "icon"}
        else:
            parts = {name: "avatar"}
        if all(
            part in files and problem_with(_download(admin, bucket, part), kind) is None
            for part, kind in parts.items()
        ):
            return True
    return False


def delete_originals(
    admin: Any, confirmed: list[Stored]
) -> tuple[list[Stored], list[str], list[str]]:
    """Delete the confirmed originals that may still go: everything is read and checked again.

    Returns what was deleted, what has changed since it was listed, and what failed.
    """
    now = find_cleanup(admin, scan(admin))
    still = {file.path for file in now.deletable}
    deleted: list[Stored] = []
    changed: list[str] = []
    failed: list[str] = []
    for file in confirmed:
        if file.path not in still:
            changed.append(file.path)
            continue
        try:
            admin.storage.from_(file.bucket).remove([file.name])
        except Exception as error:
            failed.append(f"{file.path}: could not be deleted ({type(error).__name__})")
        else:
            deleted.append(file)
    return deleted, changed, failed


def readable_size(size: int) -> str:
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KB"
    return f"{size / (1024 * 1024):.1f} MB"
