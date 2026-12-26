"""Uploaded pictures are converted to WebP in a child process; only those copies are ever saved.

One conversion runs at a time, so their memory does not add up. The child (picture_worker) has a
memory limit on Linux, a processor time limit and is killed after TIMEOUT_SECONDS. Its answer is
checked before anything is used. Every failure raises before anything has been stored.

A banner may come with a second file for its square copy. The two are one upload: one turn, and one
time limit for both. Each runs in its own child, one after the other, so their memory does not add
up and a failure names the picture that caused it.
"""

import base64
import json
import logging
import math
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException

logger = logging.getLogger("policydesk.api.images")

WORKER = Path(__file__).with_name("picture_worker.py")
MEMORY_LIMIT_BYTES = 512 * 1024 * 1024
TIMEOUT_SECONDS = 10
# Uploads allowed to wait for the running conversion; more are turned away instead of piling up.
MAX_WAITING = 4

_turn = threading.Lock()
_places = threading.BoundedSemaphore(1 + MAX_WAITING)

_REFUSALS = {
    "pixels": "{label} has too many pixels. Use a JPEG of up to 50 megapixels, "
    "or a PNG or WebP of up to 16 megapixels.",
    "damaged": "{label} could not be read. The file may be damaged. Try another picture.",
    "memory": "{label} is too large to process. Try a smaller picture.",
    "timeout": "{label} took too long to process. Try a smaller picture.",
    "crash": "{label} could not be processed. Try another picture.",
}
_COPIES = {"avatar": ("avatar",), "banner": ("wide", "icon")}
# The most a copy can weigh: pure noise with transparency at full size stays well under these.
_MOST_BYTES = {"wide": 3 * 1024 * 1024, "icon": 512 * 1024, "avatar": 512 * 1024}
_MOST_ANSWER_BYTES = 6 * 1024 * 1024
_MOST_PLACEHOLDER_CHARACTERS = 2000  # the database column's limit
_PLACEHOLDER = re.compile(r"data:image/webp;base64,[A-Za-z0-9+/]+={0,2}")
_CHILD_REFUSALS = ("pixels", "memory", "damaged")
# What the child needs to start, and nothing else: the server's secrets stay out of it.
_PASSED_ON = ("PATH", "LD_LIBRARY_PATH", "SYSTEMROOT")


@dataclass(frozen=True)
class Banner:
    wide: bytes
    icon: bytes
    placeholder: str | None


def convert_avatar(data: bytes, *, label: str) -> bytes:
    with _conversion_turn() as deadline:
        files, _ = _convert("avatar", data, label, deadline)
    return files["avatar"]


def convert_banner(
    data: bytes, *, label: str, icon: bytes | None = None, icon_label: str = ""
) -> Banner:
    """The banner's copies. The square one is made from `icon` when given, else from `data`."""
    with _conversion_turn() as deadline:
        square = None
        if icon is not None:  # First, so that running out of time is put down to the larger file.
            # A profile picture is the same copy: a square of the same size.
            square = _convert("avatar", icon, icon_label, deadline)[0]["avatar"]
        files, placeholder = _convert("banner", data, label, deadline)
    return Banner(files["wide"], files["icon"] if square is None else square, placeholder)


@contextmanager
def _conversion_turn() -> Iterator[float]:
    """Wait for one upload's turn; yields the time (monotonic) by which it must be converted."""
    if not _places.acquire(blocking=False):
        raise HTTPException(
            status_code=503,
            detail="Zentra is busy with other pictures. Try again in a moment.",
            headers={"Retry-After": "10"},
        )
    try:
        with _turn:
            yield time.monotonic() + TIMEOUT_SECONDS
    finally:
        _places.release()


def _convert(
    kind: str, data: bytes, label: str, deadline: float
) -> tuple[dict[str, bytes], str | None]:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise _refused("timeout", kind, label)
    try:
        done = subprocess.run(
            [
                sys.executable,
                "-I",
                "-B",
                str(WORKER),
                kind,
                str(MEMORY_LIMIT_BYTES),
                str(math.ceil(remaining)),  # of processor time
            ],
            input=data,
            capture_output=True,
            timeout=remaining,
            env={name: os.environ[name] for name in _PASSED_ON if name in os.environ},
        )
    except subprocess.TimeoutExpired:
        raise _refused("timeout", kind, label) from None
    if done.returncode != 0:
        logger.error("Picture converter stopped kind=%s returncode=%s", kind, done.returncode)
        out_of_time = done.returncode == -getattr(signal, "SIGXCPU", 0)
        raise _refused("timeout" if out_of_time else "crash", kind, label)
    try:
        answer = _checked(kind, done.stdout)
    except (KeyError, TypeError, ValueError, RecursionError) as error:
        logger.error(
            "Picture converter answered wrongly kind=%s error_type=%s", kind, type(error).__name__
        )
        raise _refused("crash", kind, label) from None
    if isinstance(answer, str):
        raise _refused(answer, kind, label)
    return answer


def _checked(kind: str, stdout: bytes) -> tuple[dict[str, bytes], str | None] | str:
    """The child's copies and placeholder, or the reason it refused.

    It has just read an untrusted file, so nothing it says is taken on trust: anything that is not
    what was asked for raises.
    """
    if len(stdout) > _MOST_ANSWER_BYTES:
        raise ValueError("answer too large")
    answer = json.loads(stdout)
    if "error" in answer:
        if answer["error"] not in _CHILD_REFUSALS:
            raise ValueError("unknown refusal")
        return answer["error"]
    files = {}
    for name in _COPIES[kind]:
        data = base64.b64decode(answer["files"][name], validate=True)
        is_webp = data[:4] == b"RIFF" and data[8:12] == b"WEBP"
        if not is_webp or len(data) > _MOST_BYTES[name]:
            raise ValueError("not the copy asked for")
        files[name] = data
    placeholder = answer["placeholder"]
    if placeholder is not None and (
        len(placeholder) > _MOST_PLACEHOLDER_CHARACTERS or not _PLACEHOLDER.fullmatch(placeholder)
    ):
        raise ValueError("not a placeholder")
    return files, placeholder


def _refused(reason: str, kind: str, label: str) -> HTTPException:
    logger.warning("Picture refused kind=%s reason=%s", kind, reason)
    return HTTPException(status_code=422, detail=_REFUSALS[reason].format(label=label))
