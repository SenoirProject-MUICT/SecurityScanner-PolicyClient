import json
from pathlib import Path


def _read_version() -> str:
    # The app version lives in one place: package.json at the repository root.
    try:
        return json.loads((Path(__file__).parents[5] / "package.json").read_text("utf-8"))[
            "version"
        ]
    except (OSError, ValueError, KeyError, IndexError):
        return "0.0.0"


# Read once: this is the version of the running code, even while the files are being updated.
APP_VERSION = _read_version()
