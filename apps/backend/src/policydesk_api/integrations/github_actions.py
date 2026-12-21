"""GitHub Actions reads and bounded, in-memory job log downloads."""

import base64
import binascii
import codecs
import re
import threading
import time
from collections import OrderedDict
from collections.abc import Iterable
from dataclasses import dataclass
from itertools import chain
from urllib.parse import quote

import httpx

from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    _raise_for_status,
)
from policydesk_api.integrations.workflow_yaml import load_workflow

LOG_EDGE_BYTES = 2 * 1024 * 1024
LOG_DOWNLOAD_SECONDS = 30
# Stop reading a log after this many bytes, whatever GitHub reports as its size.
LOG_MAX_BYTES = 64 * 1024 * 1024
# GitHub caps a filtered run search at 1,000 results, so this is also the most it can return.
MAX_RUNS = 1000
MAX_JOBS_PER_RUN = 500
MAX_CACHED_JOB_NAMES = 512
ERROR_BODY_BYTES = 16 * 1024
TRUNCATION_MARKER = b"\n\n[Log truncated. Open the full log on GitHub.]\n\n"
WORKFLOW_BYTES = 64 * 1024
SCANNER_ACTION = "securityscanner-scanner/action"

# A commit never changes, so the scanner job names of a workflow file are parsed once per commit.
_job_names: OrderedDict[tuple, frozenset[str]] = OrderedDict()
_job_names_lock = threading.Lock()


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

    def paginate(self, path: str, key: str, limit: int | None = None, **params: str) -> list[dict]:
        token = self.app.installation_token(self.installation_id)
        return self.app._paginate(self.path + path, token, params=params, key=key, limit=limit)

    def workflow_runs(self, sha: str) -> tuple[list[dict], bool]:
        """Return up to MAX_RUNS runs of a commit, and whether there may be more."""
        runs = self.paginate("/actions/runs", "workflow_runs", limit=MAX_RUNS, head_sha=sha)
        return runs, len(runs) >= MAX_RUNS

    def run_jobs(self, run_id: int) -> tuple[list[dict], bool]:
        """Return the jobs of the latest attempt of a run, and whether some were left out."""
        jobs = self.paginate(
            f"/actions/runs/{run_id}/jobs",
            "jobs",
            limit=MAX_JOBS_PER_RUN + 1,
            filter="latest",
        )
        return jobs[:MAX_JOBS_PER_RUN], len(jobs) > MAX_JOBS_PER_RUN

    def scanner_job_names(self, path: str, sha: str) -> frozenset[str]:
        if not re.fullmatch(r"\.github/workflows/[^/]+\.ya?ml", path):
            return frozenset()
        key = (self.installation_id, self.repository, path, sha)
        with _job_names_lock:
            if key in _job_names:
                _job_names.move_to_end(key)
                return _job_names[key]
        try:
            data = self.get(f"/contents/{quote(path)}?ref={quote(sha, safe='')}")
            if data.get("encoding") != "base64" or data.get("size", 0) > WORKFLOW_BYTES:
                names = frozenset()
            else:
                content = base64.b64decode(data["content"])
                names = _scanner_jobs(content) if len(content) <= WORKFLOW_BYTES else frozenset()
        except (GitHubNotFound, GitHubAccessDenied, binascii.Error, KeyError):
            # Not cached: the file may become readable.
            return frozenset()
        with _job_names_lock:
            _job_names[key] = names
            if len(_job_names) > MAX_CACHED_JOB_NAMES:
                _job_names.popitem(last=False)
        return names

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
                    # GitHub says "secondary rate limit" only in the body of some 403 responses.
                    _raise_for_status(_with_error_body(response))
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


def _with_error_body(response: httpx.Response) -> httpx.Response:
    """Copy a streamed error response with a bounded body, so the error can be classified."""
    body = bytearray()
    for chunk in response.iter_bytes():
        body.extend(chunk)
        if len(body) >= ERROR_BODY_BYTES:
            break
    headers = [
        (key, value)
        for key, value in response.headers.multi_items()
        if key.lower() not in ("content-encoding", "content-length", "transfer-encoding")
    ]
    return httpx.Response(
        response.status_code,
        headers=headers,
        content=bytes(body[:ERROR_BODY_BYTES]),
        request=response.request,
    )


def _scanner_jobs(content: bytes) -> frozenset[str]:
    workflow = load_workflow(content)
    jobs = workflow["jobs"] if workflow else {}
    return frozenset(
        str(job.get("name") or job_id)
        for job_id, job in jobs.items()
        if any(
            str(step.get("uses", "")).lower().partition("@")[0] == SCANNER_ACTION
            for step in job.get("steps", [])
        )
    )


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


def _log_text(
    chunks: Iterable[bytes], max_bytes: int | None = None, edge_bytes: int = LOG_EDGE_BYTES
) -> tuple[str, bool]:
    """Keep the first and last `edge_bytes` of a log, reading at most `max_bytes` of it."""
    cap = LOG_MAX_BYTES if max_bytes is None else max_bytes
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    first, last = bytearray(), bytearray()
    total = read = 0
    capped = False
    for chunk in chain(chunks, (None,)):
        final = chunk is None
        if chunk is not None:
            room = cap - read
            if len(chunk) > room:
                chunk, capped, final = chunk[:room], True, True
            read += len(chunk)
        data = decoder.decode(chunk or b"", final=final).encode("utf-8")
        total += len(data)
        remaining = edge_bytes - len(first)
        first.extend(data[:remaining])
        last.extend(data[remaining:])
        del last[: max(0, len(last) - edge_bytes)]
        if final:
            break
    if capped:
        # The end of a capped download is not the end of the log, so only the start is kept.
        return (first + TRUNCATION_MARKER).decode("utf-8", errors="ignore"), True
    if total <= 2 * edge_bytes:
        return (first + last).decode("utf-8"), False
    return (first + TRUNCATION_MARKER + last).decode("utf-8", errors="ignore"), True
