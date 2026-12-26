"""Uploaded pictures are converted to WebP in a child process; only those copies are ever saved.

One conversion runs at a time, so their memory does not add up. The child (picture_worker) has a
memory limit on Linux and is killed after TIMEOUT_SECONDS. Every failure raises before anything
has been stored.
"""

import base64
import json
import logging
import os
import subprocess
import sys
import threading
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
# What the child needs to start, and nothing else: the server's secrets stay out of it.
_PASSED_ON = ("PATH", "LD_LIBRARY_PATH", "SYSTEMROOT")


@dataclass(frozen=True)
class Banner:
    wide: bytes
    icon: bytes
    placeholder: str | None


def convert_avatar(data: bytes, *, label: str) -> bytes:
    files, _ = _convert("avatar", data, label)
    return files["avatar"]


def convert_banner(data: bytes, *, label: str) -> Banner:
    files, placeholder = _convert("banner", data, label)
    return Banner(files["wide"], files["icon"], placeholder)


def _convert(kind: str, data: bytes, label: str) -> tuple[dict[str, bytes], str | None]:
    if not _places.acquire(blocking=False):
        raise HTTPException(
            status_code=503,
            detail="Zentra is busy with other pictures. Try again in a moment.",
            headers={"Retry-After": "10"},
        )
    try:
        with _turn:
            done = subprocess.run(
                [sys.executable, "-I", str(WORKER), kind, str(MEMORY_LIMIT_BYTES)],
                input=data,
                capture_output=True,
                timeout=TIMEOUT_SECONDS,
                env={name: os.environ[name] for name in _PASSED_ON if name in os.environ},
            )
    except subprocess.TimeoutExpired:
        raise _refused("timeout", kind, label) from None
    finally:
        _places.release()
    if done.returncode != 0:
        logger.error("Picture converter stopped kind=%s returncode=%s", kind, done.returncode)
        raise _refused("crash", kind, label)
    result = json.loads(done.stdout)
    if "error" in result:
        raise _refused(result["error"], kind, label)
    files = {name: base64.b64decode(value) for name, value in result["files"].items()}
    return files, result["placeholder"]


def _refused(reason: str, kind: str, label: str) -> HTTPException:
    logger.warning("Picture refused kind=%s reason=%s", kind, reason)
    return HTTPException(status_code=422, detail=_REFUSALS[reason].format(label=label))
