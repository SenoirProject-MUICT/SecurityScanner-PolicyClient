"""Storing converted pictures and switching the row to them: all or nothing, no files left over."""

import logging
import threading
from collections.abc import Callable, Iterator
from typing import Any

from fastapi import HTTPException

logger = logging.getLogger("policydesk.api.images")

# Reading the current picture and replacing it happen as one step, so two uploads at the same time
# cannot both believe they replaced the same one and leave the other's files behind. The API runs as
# a single process.
switching = threading.Lock()


def store(admin: Any, bucket: str, files: dict[str, bytes], *, label: str) -> None:
    """Save every file, or none of them."""
    tried: list[str] = []
    for name, data in files.items():
        tried.append(name)
        # A unique object for every upload: replaced images keep a new URL, so caches never serve
        # the old one.
        options = {
            "content-type": "image/webp",
            "cache-control": "max-age=31536000, immutable",
            "upsert": "false",
        }
        try:
            admin.storage.from_(bucket).upload(name, data, options)
        except Exception as error:
            logger.error(
                "Picture storage upload failed bucket=%s error_type=%s",
                bucket,
                type(error).__name__,
            )
            remove(admin, bucket, tried)
            raise HTTPException(
                status_code=502, detail=f"{label} could not be stored. Try again."
            ) from error


def switch(
    admin: Any,
    bucket: str,
    new_names: list[str],
    *,
    stored: str,
    read: Callable[[], str | None],
    write: Callable[[], None],
    allowed: Callable[[], object] | None = None,
) -> str | None:
    """Point the row at the stored copies and answer with the value it held before. If that does
    not happen, the new copies are removed and the current picture stays."""
    with switching:
        try:
            # The conversion takes a while: the right to change the picture is asked again.
            if allowed:
                allowed()
            previous = read()
        except Exception:
            remove(admin, bucket, new_names)
            raise
        try:
            write()
        except Exception:
            # The write may have happened with only its answer lost: never remove a picture in use.
            try:
                in_use = read() == stored
            except Exception:
                in_use = True
            if not in_use:
                remove(admin, bucket, new_names)
            raise
    return previous


def remove(admin: Any, bucket: str, names: list[str]) -> None:
    try:
        admin.storage.from_(bucket).remove(names)
    except Exception as error:
        # An object nothing points at is cleanup, not a failed upload.
        logger.warning(
            "Picture objects could not be removed bucket=%s error_type=%s",
            bucket,
            type(error).__name__,
        )


def walk(admin: Any, bucket: str, folder: str, page_size: int) -> Iterator[tuple[str, int]]:
    """Every file in `folder` and the folders inside it, as (name, size), page by page."""
    offset = 0
    while True:
        options = {"limit": page_size, "offset": offset}
        entries = admin.storage.from_(bucket).list(folder, options)
        if not entries:
            return
        offset += len(entries)
        for entry in entries:
            name = f"{folder}/{entry['name']}" if folder else entry["name"]
            if entry.get("id") is None:  # a folder
                yield from walk(admin, bucket, name, page_size)
            else:
                yield name, (entry.get("metadata") or {}).get("size", 0)


def remove_folder(admin: Any, bucket: str, folder: str, page_size: int) -> None:
    """Remove every file of the owner whose folder this is. Never raises: what it was called for
    has already happened."""
    if not folder:  # The empty name is the whole bucket.
        return
    try:
        remove_folder_checked(admin, bucket, folder, page_size)
    except Exception as error:
        logger.warning(
            "Picture folder could not be emptied bucket=%s folder=%s error_type=%s",
            bucket,
            folder,
            type(error).__name__,
        )


def remove_folder_checked(admin: Any, bucket: str, folder: str, page_size: int) -> None:
    """Remove every file under `folder`, raising if listing, removing, or verification fails."""
    if not folder:
        raise ValueError("Refusing to remove the root storage folder.")
    # Listed in full first: removing while paging would skip files.
    names = [name for name, _size in walk(admin, bucket, folder, page_size)]
    for start in range(0, len(names), page_size):
        admin.storage.from_(bucket).remove(names[start : start + page_size])
    remaining = next(walk(admin, bucket, folder, page_size), None)
    if remaining is not None:
        raise RuntimeError(f"Storage folder {bucket}/{folder} is not empty after removal.")
