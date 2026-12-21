"""Reads of one file at one commit with a repository-scoped, read-only token."""

import base64
import binascii
from urllib.parse import quote

from policydesk_api.integrations.github import GitHubApp, GitHubError, GitHubNotFound

# GitHub returns file content inline up to 1 MB; larger files are never stored as training text.
MAX_FILE_BYTES = 1024 * 1024


class FileTooLarge(Exception):
    """The file is over the size cap. The size is the only thing learned about it."""


class GitHubContents:
    def __init__(self, app: GitHubApp, token: str, repository_id: int) -> None:
        self.app = app
        self.token = token
        # By ID, so a renamed or transferred repository's old name cannot reach another repository.
        self.path = f"/repositories/{repository_id}"

    def read(self, path: str, ref: str) -> bytes | None:
        """Return the raw bytes of a regular file at a commit, or None if there is no such file."""
        if not _is_repository_path(path):
            return None
        url = f"{self.app.api_url}{self.path}/contents/{quote(path, safe='/')}"
        try:
            data = self.app._send(
                "GET", url, self.app._headers(self.token), params={"ref": ref}
            ).json()
        except GitHubNotFound:
            return None
        if not isinstance(data, dict) or data.get("type") != "file":
            # A directory, symlink or submodule is not a file whose hash the scanner recorded.
            return None
        size = data.get("size")
        if type(size) is not int:
            raise GitHubError("GitHub returned an unexpected file response.")
        if size > MAX_FILE_BYTES:
            raise FileTooLarge
        if data.get("encoding") != "base64" or not isinstance(data.get("content"), str):
            raise GitHubError("GitHub returned an unexpected file response.")
        try:
            content = base64.b64decode(data["content"])
        except (binascii.Error, ValueError):
            raise GitHubError("GitHub returned an unreadable file.") from None
        if len(content) > MAX_FILE_BYTES:
            raise FileTooLarge
        return content


def _is_repository_path(path: str) -> bool:
    """Scan records come from a workflow artifact, so the path is untrusted: stay inside the repo."""
    return (
        bool(path)
        and "\\" not in path
        and all(ord(char) >= 32 for char in path)
        and all(part not in ("", ".", "..") for part in path.split("/"))
    )
