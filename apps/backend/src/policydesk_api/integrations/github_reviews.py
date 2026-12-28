"""The GitHub calls that turn a recorded review decision into a check run and a job re-run."""

from typing import Any
from urllib.parse import quote

import httpx

from policydesk_api.integrations.github import (
    GitHubApp,
    GitHubError,
    GitHubRateLimited,
    GitHubRefused,
    GitHubResultUnknown,
    _error_message,
)
from policydesk_api.integrations.github_scans import GitHubScans


class GitHubReviews(GitHubScans):
    def _write(self, method: str, path: str, body: dict) -> Any:
        return self.app._send(
            method,
            self.app.api_url + self.path + path,
            self.app._headers(self.token),
            retries=0,  # a repeated POST could create a second check run
            json=body,
        ).json()

    def check_runs(self, head_sha: str, name: str, app_id: int) -> list[dict]:
        return self._items(
            f"/commits/{head_sha}/check-runs",
            "check_runs",
            1000,
            check_name=name,
            app_id=app_id,
            filter="all",
        )

    def create_check_run(self, body: dict) -> None:
        self._write("POST", "/check-runs", body)

    def update_check_run(self, check_run_id: int, body: dict) -> None:
        self._write("PATCH", f"/check-runs/{int(check_run_id)}", body)

    def compare_status(self, base_sha: str, head_sha: str) -> str | None:
        """How head relates to base: "ahead" or "identical" when base is still in its history."""
        return self._json(f"/compare/{base_sha}...{head_sha}", {"per_page": 1}).get("status")

    def latest_jobs(self, run_id: int) -> list[dict]:
        return self._items(f"/actions/runs/{run_id}/jobs", "jobs", 100, filter="latest")

    def rerun_job(self, job_id: int) -> tuple[int, str]:
        """Re-run one job (and what depends on it). Returns the status and GitHub's reason."""
        url = f"{self.app.api_url}{self.path}/actions/jobs/{quote(str(int(job_id)))}/rerun"
        try:
            response = self.app.http.post(url, headers=self.app._headers(self.token))
        except httpx.TransportError:
            raise GitHubError("GitHub could not be reached. Try again in a few minutes.") from None
        return response.status_code, "" if response.is_success else _error_message(response)

    def workflow_state(self, workflow_id: int) -> str | None:
        return self._json(f"/actions/workflows/{int(workflow_id)}").get("state")

    def rerun_run(self, run_id: int) -> None:
        """Run the whole workflow run again. Sent once: a repeat would cost a second scan.

        GitHubRefused and GitHubRateLimited mean nothing started. GitHubResultUnknown means it may have.
        """
        url = f"{self.app.api_url}{self.path}/actions/runs/{int(run_id)}/rerun"
        unknown = "GitHub did not answer."
        try:
            response = self.app.http.post(url, headers=self.app._headers(self.token))
        except httpx.RequestError:  # also a reply that arrived but cannot be read
            raise GitHubResultUnknown(unknown) from None
        status = response.status_code
        if status == 201:
            return
        if not 400 <= status < 500:
            raise GitHubResultUnknown(unknown)
        message = _error_message(response)
        if (
            status == 429
            or response.headers.get("x-ratelimit-remaining") == "0"
            or "rate limit" in message.lower()
        ):
            raise GitHubRateLimited("GitHub's rate limit was reached. Try again in a few minutes.")
        raise GitHubRefused(status, message)


def review_client(app: GitHubApp, token: str, owner: str, repository: str) -> GitHubReviews:
    return GitHubReviews(app, token, owner, repository)
