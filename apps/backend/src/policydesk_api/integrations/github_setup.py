"""The writes behind "Set up scanner for me": one branch, one signed commit, one pull request.

The client holds a repository-scoped installation token that can write contents, pull requests and
workflow files. It only ever writes under the policydesk/ branch namespace, so it cannot push to the
default branch or to anyone else's branch even if a caller passes a wrong name.
"""

import base64
import re

import httpx

from policydesk_api.integrations.github import (
    GitHubError,
    GitHubRefused,
    GitHubResultUnknown,
    GitHubUnauthorized,
    _error_message,
    _raise_for_status,
)
from policydesk_api.integrations.github_scans import GitHubScans

BRANCH_PREFIX = "policydesk/"
BRANCH = re.compile(r"policydesk/[A-Za-z0-9][A-Za-z0-9._-]{0,100}")
OID = re.compile(r"[0-9a-f]{40}")
UNKNOWN_RESULT = "GitHub had an error, so the result is unknown. Check the repository's pull requests before trying again."

COMMIT_MUTATION = """
mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid } }
}
"""


def _checked_branch(name: str) -> str:
    if not BRANCH.fullmatch(name) or ".." in name or name.endswith((".lock", ".")):
        raise ValueError("Setup only writes to branches named policydesk/<name>.")
    return name


class GitHubSetup(GitHubScans):
    def __init__(self, app, token: str, owner: str, repository: str) -> None:
        super().__init__(app, token, owner, repository)
        self.owner = owner
        self.repository = repository

    def tree(self, sha: str) -> tuple[list[str], bool]:
        """Every file path at a commit (one API call), and whether GitHub cut the list short."""
        if not OID.fullmatch(sha):
            raise GitHubError("GitHub returned an invalid commit id.")
        data = self._json(f"/git/trees/{sha}", {"recursive": "1"})
        entries = data.get("tree")
        if not isinstance(entries, list):
            raise GitHubError("GitHub did not return the repository's file list.")
        return [
            entry["path"]
            for entry in entries
            if entry.get("type") == "blob" and isinstance(entry.get("path"), str)
        ], bool(data.get("truncated"))

    def create_branch(self, name: str, sha: str) -> bool:
        """Create the branch at a commit. False if the name is taken."""
        _checked_branch(name)
        try:
            self._write("POST", "/git/refs", {"ref": f"refs/heads/{name}", "sha": sha})
        except GitHubRefused as error:
            if error.status == 422 and "already exists" in str(error).lower():
                return False
            raise
        return True

    def commit(self, branch: str, expected_head: str, message: str, files: dict[str, str]) -> str:
        """One commit adding or replacing files, signed by GitHub. Returns the commit id."""
        _checked_branch(branch)
        data, errors = self.app.graphql(
            self.token,
            COMMIT_MUTATION,
            {
                "input": {
                    "branch": {
                        "repositoryNameWithOwner": f"{self.owner}/{self.repository}",
                        "branchName": branch,
                    },
                    "message": {"headline": message},
                    "expectedHeadOid": expected_head,
                    "fileChanges": {
                        "additions": [
                            {
                                "path": path,
                                "contents": base64.b64encode(content.encode()).decode(),
                            }
                            for path, content in files.items()
                        ]
                    },
                }
            },
        )
        if errors:
            raise GitHubRefused(
                422,
                " ".join(
                    str(error.get("message") or "GitHub refused the commit.") for error in errors
                ),
            )
        oid = ((data.get("createCommitOnBranch") or {}).get("commit") or {}).get("oid")
        if not isinstance(oid, str) or not OID.fullmatch(oid):
            raise GitHubResultUnknown(UNKNOWN_RESULT)
        return oid

    def open_pull(self, title: str, body: str, head: str, base: str) -> dict:
        _checked_branch(head)
        return self._write(
            "POST",
            "/pulls",
            {
                "title": title,
                "body": body,
                "head": head,
                "base": base,
                "maintainer_can_modify": False,
            },
        )

    def _write(self, method: str, path: str, body: dict) -> dict:
        try:
            response = self.app.http.request(
                method,
                f"{self.app.api_url}{self.path}{path}",
                headers={"User-Agent": "policydesk-api", **self.app._headers(self.token)},
                json=body,
            )
        except httpx.TransportError as error:
            raise GitHubResultUnknown(UNKNOWN_RESULT) from error
        if response.is_success:
            try:
                return response.json()
            except ValueError as error:
                raise GitHubResultUnknown(UNKNOWN_RESULT) from error
        if response.status_code == 401:
            raise GitHubUnauthorized(
                "GitHub denied access. Check that your GitHub App is still installed."
            )
        if (
            response.status_code in (403, 404, 409, 422)
            and response.headers.get("x-ratelimit-remaining") != "0"
            and "rate limit" not in _error_message(response).lower()
        ):
            raise GitHubRefused(response.status_code, _error_message(response))
        if response.status_code >= 500 or response.status_code == 408:
            raise GitHubResultUnknown(UNKNOWN_RESULT)
        if response.status_code not in (401, 403, 404, 429):
            raise GitHubRefused(response.status_code, _error_message(response))
        _raise_for_status(response)
        raise GitHubResultUnknown(UNKNOWN_RESULT)  # pragma: no cover
