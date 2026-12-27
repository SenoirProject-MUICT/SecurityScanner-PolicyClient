from os import getenv
from pathlib import Path


def _read_version() -> str:
    if version := getenv("POLICYDESK_APP_VERSION", "").strip().removeprefix("v"):
        return version
    try:
        version = (Path(__file__).parents[5] / "VERSION").read_text("utf-8").strip()
        return version.removeprefix("v") or "0.0.0"
    except (OSError, IndexError, UnicodeError):
        return "0.0.0"


# Read once: this is the version of the running code, even while the files are being updated.
APP_VERSION = _read_version()
