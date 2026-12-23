"""Installation-scoped GitHub Actions reads for scanner imports."""

import re
from datetime import datetime
from typing import Any
from urllib.parse import quote

import httpx

from policydesk_api.integrations.github import (
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    _raise_for_status,
)


class InvalidArtifact(ValueError):
    pass


class GitHubScans:
    def __init__(self, app: GitHubApp, token: str, owner: str, repository: str) -> None:
        self.app = app
        self.token = token
        self.path = f"/repos/{quote(owner, safe='')}/{quote(repository, safe='')}"

    def _json(self, path: str, params: dict | None = None) -> Any:
        response = self.app._send(
            "GET", self.app.api_url + self.path + path, self.app._headers(self.token), params=params
        )
        return response.json()

    def _items(self, path: str, key: str | None, limit: int, **params) -> list[dict]:
        # Construct pagination locally so response links cannot redirect the installation token.
        items: list[dict] = []
        per_page = min(limit, 100)
        for page in range(1, (limit + per_page - 1) // per_page + 1):
            data = self._json(path, {**params, "per_page": per_page, "page": page})
            batch = data[key] if key else data
            items.extend(batch)
            if len(batch) < per_page:
                break
        return items[:limit]

    def default_branch(self, repository_id: int) -> str:
        data = self._json("")
        branch = data.get("default_branch")
        if data.get("id") != repository_id or not isinstance(branch, str) or not branch:
            raise GitHubError("GitHub did not confirm the repository’s default branch.")
        return branch

    def branch_head(self, branch: str) -> str:
        if any(part in {"", ".", ".."} for part in branch.split("/")):
            raise GitHubError("GitHub returned an invalid default branch ref.")
        data = self._json(f"/git/ref/heads/{quote(branch, safe='/')}")
        sha = (data.get("object") or {}).get("sha")
        if not isinstance(sha, str) or not re.fullmatch(r"[a-f0-9]{40}", sha):
            raise GitHubError("GitHub did not confirm the default branch commit.")
        return sha

    def workflow_paths(self, ref: str) -> list[str]:
        try:
            rows = self._json("/contents/.github/workflows", {"ref": ref})
        except GitHubNotFound:
            return []
        if not isinstance(rows, list):
            raise GitHubError("GitHub did not return a workflows directory.")
        return [
            row["path"]
            for row in rows
            if row.get("type") == "file" and isinstance(row.get("path"), str)
        ]

    def job_file(self, ref: str) -> dict | None:
        data = self.workflow("job.yml", ref)
        if data is None or isinstance(data, dict) and data.get("type") != "file":
            return data
        if isinstance(data, dict):
            # Contents can dereference a symlink. Check the root directory entry at the same commit.
            entries = self._json("/contents", {"ref": ref})
            if isinstance(entries, list) and any(
                item.get("path") == "job.yml"
                and item.get("type") == "file"
                and not item.get("submodule_git_url")
                and item.get("sha") == data.get("sha")
                for item in entries
            ):
                return data
        return {"type": "unverified"}

    def latest_workflow_run(self, path: str) -> dict | None:
        filename = quote(path.rsplit("/", 1)[-1], safe="")
        runs = self._json(f"/actions/workflows/{filename}/runs", {"per_page": 1})["workflow_runs"]
        return runs[0] if runs else None

    def pull_request(self, number: int) -> dict:
        return self._json(f"/pulls/{number}")

    def run(self, run_id: int, attempt: int | None = None) -> dict:
        suffix = f"/attempts/{attempt}" if attempt is not None else ""
        return self._json(f"/actions/runs/{run_id}{suffix}")

    def runs(self, head_sha: str | None = None, created: str | None = None) -> list[dict]:
        params = {"head_sha": head_sha} if head_sha else {"created": created}
        return self._items("/actions/runs", "workflow_runs", 1000, **params)

    def pull_requests_at(self, head_sha: str) -> list[dict]:
        return self._items(f"/commits/{head_sha}/pulls", None, 100)

    def issue_events(self, number: int, *, limit: int = 3000) -> list[dict]:
        events = self._items(f"/issues/{number}/events", None, limit)
        if len(events) >= limit:  # oldest first: the newest would be missing
            raise GitHubError("This pull request has too many events to check.")
        return events

    def pull_requests_for_branch(self, owner: str, branch: str, since: datetime) -> list[dict]:
        """Pull requests into this repository from a branch: open ones, then those closed lately.

        Bounded by time, never by count. "closed_at" is never later than "updated_at", so the
        newest-updated-first list of closed ones ends at the first update before `since`.
        """
        pulls: list[dict] = []
        for state in ("open", "closed"):
            query = {"state": state, "head": f"{owner}:{branch}", "per_page": 100}
            page, more = 1, True
            while more:
                batch = self._json(
                    "/pulls", {**query, "sort": "updated", "direction": "desc", "page": page}
                )
                more = len(batch) == 100
                for pull in batch:
                    updated = pull.get("updated_at")
                    if state == "closed" and updated and datetime.fromisoformat(updated) < since:
                        more = False
                        break
                    pulls.append(pull)
                page += 1
        return pulls

    def jobs(self, run_id: int, attempt: int, *, limit: int = 1000) -> list[dict]:
        return self._items(f"/actions/runs/{run_id}/attempts/{attempt}/jobs", "jobs", limit)

    def annotations(self, check_id: int, limit: int) -> list[dict]:
        return self._items(f"/check-runs/{check_id}/annotations", None, limit)

    def workflow(self, path: str, ref: str) -> dict | None:
        try:
            return self._json(f"/contents/{quote(path, safe='/')}", {"ref": ref})
        except GitHubNotFound:
            return None

    def artifacts(self, run_id: int, name: str, *, limit: int = 1000) -> list[dict]:
        return self._items(f"/actions/runs/{run_id}/artifacts", "artifacts", limit, name=name)

    def download(self, artifact_id: int, limit: int) -> bytes | None:
        url = f"{self.app.api_url}{self.path}/actions/artifacts/{artifact_id}/zip"
        try:
            with self.app.http.stream(
                "GET", url, headers=self.app._headers(self.token), follow_redirects=False
            ) as response:
                if response.status_code in (404, 410):
                    return None
                if response.status_code == 302:
                    location = response.headers.get("location", "")
                else:
                    _raise_for_status(response)
                    return _read_zip(response, limit)
            target = httpx.URL(location)
            if (
                target.scheme != "https"
                or target.userinfo
                or target.port not in (None, 443)
                or not target.host.endswith(
                    (".blob.core.windows.net", ".actions.githubusercontent.com")
                )
            ):
                raise GitHubError("GitHub returned an unexpected artifact download location.")
            # Use a fresh client so the signed storage request carries no installation credentials.
            with (
                httpx.Client(timeout=15, trust_env=False) as storage,
                storage.stream(
                    "GET", target, headers={"Accept-Encoding": "identity"}, follow_redirects=False
                ) as response,
            ):
                if response.status_code in (404, 410):
                    return None
                if not response.is_success:
                    raise GitHubError("GitHub artifact storage returned an unexpected response.")
                return _read_zip(response, limit)
        except (httpx.HTTPError, httpx.InvalidURL):
            raise GitHubError("GitHub artifact storage could not be reached.") from None


def _read_zip(response: httpx.Response, limit: int) -> bytes:
    size = response.headers.get("content-length", "")
    if size.isascii() and size.isdigit() and (len(size) > 12 or int(size) > limit):
        raise InvalidArtifact("Scanner artifact exceeds the compressed size limit.")
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise InvalidArtifact("Scanner artifact has an unexpected transport encoding.")
    data = bytearray()
    for chunk in response.iter_raw(chunk_size=64 * 1024):
        if len(data) + len(chunk) > limit:
            raise InvalidArtifact("Scanner artifact exceeds the compressed size limit.")
        data.extend(chunk)
    return bytes(data)
