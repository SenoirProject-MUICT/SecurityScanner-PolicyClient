"""GitHub Actions reads and bounded, in-memory job log downloads."""

import base64
import binascii
import codecs
import re
import time
from collections.abc import Iterable
from dataclasses import dataclass
from itertools import chain
from urllib.parse import quote

import httpx
import yaml

from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    _raise_for_status,
)

LOG_EDGE_BYTES = 2 * 1024 * 1024
LOG_DOWNLOAD_SECONDS = 30
TRUNCATION_MARKER = b"\n\n[Log truncated. Open the full log on GitHub.]\n\n"
WORKFLOW_BYTES = 64 * 1024
SCANNER_ACTION = "securityscanner-scanner/action"


@dataclass(frozen=True)
class Actions:
    app: GitHubApp
    installation_id: int
    repository: str

    @property
    def path(self) -> str:
        return "/repos/" + "/".join(quote(part, safe="") for part in self.repository.split("/"))

    def get(self, path: str) -> dict:
        token = self.app.installation_token(self.installation_id)
        return self.app._request("GET", self.path + path, token).json()

    def paginate(self, path: str, key: str, **params: str) -> list[dict]:
        token = self.app.installation_token(self.installation_id)
        return self.app._paginate(self.path + path, token, params=params, key=key)

    def workflow_runs(self, sha: str) -> list[dict]:
        runs = self.paginate("/actions/runs", "workflow_runs", head_sha=sha)
        # GitHub limits filtered searches to 1,000 results. Unfiltered listing has no search cap.
        if len(runs) >= 1000:
            runs = [
                run
                for run in self.paginate("/actions/runs", "workflow_runs")
                if run["head_sha"] == sha
            ]
        return runs

    def scanner_job_names(self, path: str, sha: str) -> frozenset[str]:
        if not re.fullmatch(r"\.github/workflows/[^/]+\.ya?ml", path):
            return frozenset()
        try:
            data = self.get(f"/contents/{quote(path)}?ref={quote(sha, safe='')}")
            if data.get("encoding") != "base64" or data.get("size", 0) > WORKFLOW_BYTES:
                return frozenset()
            content = base64.b64decode(data["content"])
            if len(content) > WORKFLOW_BYTES:
                return frozenset()
            workflow = yaml.load(content, Loader=yaml.BaseLoader)
        except (
            GitHubNotFound,
            GitHubAccessDenied,
            binascii.Error,
            KeyError,
            RecursionError,
            yaml.YAMLError,
        ):
            return frozenset()
        jobs = workflow.get("jobs") if isinstance(workflow, dict) else None
        if not isinstance(jobs, dict):
            return frozenset()
        return frozenset(
            str(job.get("name") or job_id)
            for job_id, job in jobs.items()
            if isinstance(job, dict)
            and isinstance(job.get("steps"), list)
            and any(
                isinstance(step, dict)
                and str(step.get("uses", "")).lower().partition("@")[0] == SCANNER_ACTION
                for step in job["steps"]
            )
        )

    def job_log(self, job_id: int) -> tuple[str, bool]:
        token = self.app.installation_token(self.installation_id)
        url = f"{self.app.api_url}{self.path}/actions/jobs/{job_id}/logs"
        deadline = time.monotonic() + LOG_DOWNLOAD_SECONDS
        try:
            with self.app.http.stream(
                "GET",
                url,
                headers={**self.app._headers(token), "Accept-Encoding": "identity"},
                follow_redirects=False,
            ) as response:
                if response.status_code == 200:
                    return _log_text(_log_chunks(response, deadline))
                if response.status_code not in (301, 302, 303, 307, 308):
                    _raise_for_status(response)
                    raise GitHubError("GitHub returned an unexpected response for the job log.")
                signed_url = _signed_log_url(response.headers.get("location", ""), self.app.api_url)
            # The signed URL is itself a credential. Send a standalone request without API headers,
            # client cookies, default auth, or automatic redirects.
            request = httpx.Request("GET", signed_url, headers={"Accept-Encoding": "identity"})
            response = self.app.http.send(request, stream=True, auth=None, follow_redirects=False)
            try:
                if response.status_code in (404, 410):
                    raise GitHubNotFound("This job log is no longer available on GitHub.")
                if response.status_code != 200:
                    raise GitHubError("GitHub could not provide the job log.")
                return _log_text(_log_chunks(response, deadline))
            finally:
                response.close()
        except (httpx.HTTPError, httpx.InvalidURL):
            # HTTPX exceptions may contain the signed URL.
            raise GitHubError("GitHub could not provide the job log.") from None


def _signed_log_url(location: str, api_url: str) -> httpx.URL:
    api = httpx.URL(api_url)
    url = api.join(location)
    trusted_host = url.host == api.host or url.host.endswith(
        (".actions.githubusercontent.com", ".blob.core.windows.net")
    )
    if (
        not location
        or url.scheme != "https"
        or not trusted_host
        or url.userinfo
        or url.port is not None
        or url.fragment
    ):
        raise GitHubError("GitHub returned an unexpected job log redirect.")
    return url


def _log_chunks(response: httpx.Response, deadline: float) -> Iterable[bytes]:
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise GitHubError("GitHub returned an unexpected job log encoding.")
    for chunk in response.iter_bytes():
        if time.monotonic() > deadline:
            raise GitHubError("The GitHub job log download timed out.")
        yield chunk


def _log_text(chunks: Iterable[bytes]) -> tuple[str, bool]:
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    first, last = bytearray(), bytearray()
    total = 0
    for chunk in chain(chunks, (None,)):
        data = decoder.decode(chunk or b"", final=chunk is None).encode("utf-8")
        total += len(data)
        remaining = LOG_EDGE_BYTES - len(first)
        first.extend(data[:remaining])
        last.extend(data[remaining:])
        del last[: max(0, len(last) - LOG_EDGE_BYTES)]
    if total <= 2 * LOG_EDGE_BYTES:
        return (first + last).decode("utf-8"), False
    return (first + TRUNCATION_MARKER + last).decode("utf-8", errors="ignore"), True
