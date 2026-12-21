"""Installation-scoped GitHub Actions reads for scanner imports."""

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

    def _json(self, path: str, params: dict | None = None) -> dict:
        response = self.app._send(
            "GET", self.app.api_url + self.path + path, self.app._headers(self.token), params=params
        )
        return response.json()

    def _items(self, path: str, key: str | None, limit: int, **params) -> list[dict]:
        # Construct pagination locally so response links cannot redirect the installation token.
        items: list[dict] = []
        for page in range(1, (limit + 99) // 100 + 1):
            data = self._json(path, {**params, "per_page": 100, "page": page})
            batch = data[key] if key else data
            items.extend(batch)
            if len(batch) < 100:
                break
        return items[:limit]

    def default_branch(self, repository_id: int) -> str:
        data = self._json("")
        branch = data.get("default_branch")
        if data.get("id") != repository_id or not isinstance(branch, str) or not branch:
            raise GitHubError("GitHub did not confirm the repository’s default branch.")
        return branch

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

    def jobs(self, run_id: int, attempt: int) -> list[dict]:
        return self._items(f"/actions/runs/{run_id}/attempts/{attempt}/jobs", "jobs", 1000)

    def annotations(self, check_id: int, limit: int) -> list[dict]:
        return self._items(f"/check-runs/{check_id}/annotations", None, limit)

    def workflow(self, path: str, ref: str) -> dict | None:
        try:
            return self._json(f"/contents/{quote(path, safe='/')}", {"ref": ref})
        except GitHubNotFound:
            return None

    def artifacts(self, run_id: int, name: str) -> list[dict]:
        return self._items(f"/actions/runs/{run_id}/artifacts", "artifacts", 1000, name=name)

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
