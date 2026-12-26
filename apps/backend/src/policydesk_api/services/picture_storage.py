"""Storing converted pictures and switching the row to them: all or nothing, no files left over."""

import logging
import threading
from collections.abc import Callable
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
