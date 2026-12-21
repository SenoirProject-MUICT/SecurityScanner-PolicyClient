from base64 import b64encode
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import AuthenticatedUser, get_current_user
from policydesk_api.core import permissions
from policydesk_api.core.config import Settings
from policydesk_api.integrations.github import GitHubApp, GitHubError
from policydesk_api.integrations.github_actions import LOG_EDGE_BYTES, TRUNCATION_MARKER, Actions
from policydesk_api.main import app
from policydesk_api.repositories import repository_integrations
from policydesk_api.services import pull_request_checks
from tests.support.github_data import pull_request


def test_checks_and_logs_require_authentication():
    with TestClient(app) as client:
        for suffix in ("checks", "checks/jobs/23/log"):
            response = client.get(f"/api/v1/review-requests/pr/{suffix}?workspace_id=workspace")
            assert response.status_code == 401


def test_checks_and_logs_are_documented():
    paths = app.openapi()["paths"]
    log = paths["/api/v1/review-requests/{request_id}/checks/jobs/{job_id}/log"]["get"]
    assert set(log["responses"]["200"]["content"]) == {"text/plain"}
    assert "409" in log["responses"]
    assert "429" in log["responses"]
    assert "/api/v1/review-requests/{request_id}/checks" in paths


class LogStream(httpx.SyncByteStream):
    def __iter__(self):
        yield b"A" * LOG_EDGE_BYTES
        yield b"middle"
        yield b"Z" * LOG_EDGE_BYTES


@pytest.fixture
def checks_client(monkeypatch):
    repo = {"id": "repo", "full_name": "octo/web-app", "connection_id": "conn", "is_linked": True}
    target = {"id": "pr", "repository_id": "repo", "number": 1, "head_sha": "old-head"}
    connection = {"status": "active", "installation_id": 1}
    member = {"status": "active"}
    config = {}
    monkeypatch.setattr(permissions, "get_membership_row", lambda *_: member)
    monkeypatch.setattr(repository_integrations, "get_review_request_row", lambda *_: target)
    monkeypatch.setattr(repository_integrations, "get_repository_row", lambda *_: repo)
    monkeypatch.setattr(repository_integrations, "get_connection_row", lambda *_: connection)
    db = Mock()
    db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = [
        config
    ]
    github = GitHubApp(Settings())
    monkeypatch.setattr(github, "installation_token", lambda _: "installation-token")
    monkeypatch.setattr(pull_request_checks, "get_github_app", lambda: github)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(
        "person", "person@example.com", "Person", "fake", db
    )
    try:
        with TestClient(app) as client:
            yield client, github, member, config
    finally:
        app.dependency_overrides.pop(get_current_user)


ROOT = "/api/v1/review-requests/pr/checks"
PARAMS = {"workspace_id": "workspace"}
GH_REPO = "/repos/octo/web-app"
SIGNED_LOG = "https://productionresultssa1.blob.core.windows.net/log/job?sig=secret"


def test_paginates_all_runs_and_jobs_and_caches_progress(checks_client):
    client, github, _, config = checks_client
    config.update(check_name="Custom Scan", workflow_path_override=".github/workflows/config.yml")
    calls = []
    start = "2026-01-01T00:00:00Z"
    end = "2026-01-01T00:00:10Z"

    def upstream(request):
        path = request.url.path.removeprefix(GH_REPO)
        calls.append(path)
        assert request.headers["Authorization"] == "Bearer installation-token"
        page = request.url.params.get("page", "1")
        if path == "/pulls/1":
            return httpx.Response(200, json=pull_request())
        if path == "/actions/runs":
            assert request.url.params["head_sha"] == "head-sha"
            second = page == "2"
            headers = (
                {}
                if second
                else {
                    "Link": f'<{github.api_url}{GH_REPO}{path}?page=2&head_sha=head-sha>; rel="next"'
                }
            )
            return httpx.Response(
                200,
                headers=headers,
                json={
                    "workflow_runs": [
                        {
                            "id": int(page),
                            "name": f"Workflow {page}",
                            "status": "in_progress",
                            "run_started_at": start,
                            "path": f".github/workflows/{'config' if second else 'test'}.yml@feature",
                        }
                    ]
                },
            )
        if path == "/contents/.github/workflows/test.yml":
            assert request.url.params["ref"] == "head-sha"
            workflow = b"""jobs:
  scan:
    name: Scan
    steps:
      - uses: SecurityScanner-Scanner/action@v1
  build:
    steps:
      - run: echo SecurityScanner-Scanner/action@v1
"""
            return httpx.Response(
                200, json={"content": b64encode(workflow).decode(), "encoding": "base64"}
            )
        if path == "/contents/.github/workflows/config.yml":
            return httpx.Response(404)
        if path == "/actions/runs/1/jobs" and page == "1":
            assert request.url.params["filter"] == "all"
            next_url = f"{github.api_url}{GH_REPO}{path}?page=2&filter=all"
            return httpx.Response(
                200,
                headers={"Link": f'<{next_url}>; rel="next"'},
                json={
                    "jobs": [
                        {
                            "id": 21,
                            "name": "Scan (ubuntu)",
                            "status": "in_progress",
                            "steps": [
                                {
                                    "number": 1,
                                    "name": "Build",
                                    "status": "completed",
                                    "conclusion": "success",
                                    "started_at": start,
                                    "completed_at": end,
                                },
                                {"number": 2, "name": "Scan", "status": "in_progress"},
                                {"number": 3, "name": "Report", "status": "queued"},
                            ],
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={
                "jobs": [
                    {
                        "id": 22 if path == "/actions/runs/1/jobs" else 23,
                        "name": "Custom Scan",
                        "status": "completed",
                        "conclusion": "failure",
                        "started_at": start,
                        "completed_at": end,
                    }
                ]
            },
        )

    github.http = httpx.Client(transport=httpx.MockTransport(upstream))
    response = client.get(ROOT, params=PARAMS)
    assert response.status_code == 200, response.text
    assert response.json()["head_sha"] == "head-sha"
    first, second = response.json()["runs"]
    job, other_job = first["jobs"]
    assert job["id"] == 21 and job["is_scanner"]
    assert job["html_url"] == "https://github.com/octo/web-app/actions/runs/1/job/21"
    assert [step["status"] for step in job["steps"]] == ["completed", "in_progress", "queued"]
    assert job["steps"][0]["duration_seconds"] == 10
    assert other_job["duration_seconds"] == 10
    assert not other_job["is_scanner"]
    assert second["jobs"][0]["is_scanner"]
    assert calls.count("/actions/runs") == 2
    assert calls.count("/actions/runs/1/jobs") == 2
    count = len(calls)
    assert client.get(ROOT, params=PARAMS).json() == response.json()
    assert len(calls) == count


@pytest.mark.parametrize(
    ("status", "head", "location", "expected"),
    [
        ("completed", "head-sha", SIGNED_LOG, 200),
        ("in_progress", "head-sha", SIGNED_LOG, 409),
        ("completed", "other-head", SIGNED_LOG, 404),
        ("completed", "head-sha", "https://evil.test/log", 502),
        (
            "completed",
            "head-sha",
            "https://evil.test@productionresultssa1.blob.core.windows.net/log",
            502,
        ),
        ("completed", "head-sha", "http://productionresultssa1.blob.core.windows.net/log", 502),
    ],
)
def test_job_log_redirect_status_scope_and_size(
    checks_client, status, head, location, expected, caplog
):
    client, github, _, _ = checks_client
    paths = []

    def upstream(request):
        path = request.url.path.removeprefix(GH_REPO)
        paths.append(path)
        if request.url.host != "api.github.com":
            assert str(request.url) == SIGNED_LOG
            assert "Authorization" not in request.headers
            assert "Cookie" not in request.headers
            return httpx.Response(200, stream=LogStream())
        assert request.headers["Authorization"] == "Bearer installation-token"
        if path == "/pulls/1":
            return httpx.Response(200, json=pull_request())
        if path == "/actions/jobs/23":
            return httpx.Response(200, json={"status": status, "head_sha": head, "run_id": 3})
        assert path == "/actions/jobs/23/logs"
        return httpx.Response(302, headers={"Location": location})

    github.http = httpx.Client(
        transport=httpx.MockTransport(upstream), cookies={"example": "cookie"}
    )
    response = client.get(f"{ROOT}/jobs/23/log", params=PARAMS)
    assert response.status_code == expected, response.text[:100]
    assert "sig=secret" not in caplog.text and "installation-token" not in caplog.text
    if expected == 200:
        assert response.content == b"A" * LOG_EDGE_BYTES + TRUNCATION_MARKER + b"Z" * LOG_EDGE_BYTES
        assert response.headers["Content-Type"] == "text/plain; charset=utf-8"
        assert response.headers["Cache-Control"] == "no-store"
        assert response.headers["X-Log-Truncated"] == "true"
        assert "https://github.com/octo/web-app/actions/runs/3/job/23" in response.headers["Link"]
    else:
        assert "/log/job" not in paths
    if expected in (404, 409):
        assert len(paths) == 2
    if expected == 409:
        assert "not available yet" in response.json()["detail"]


def test_non_member_cannot_fetch_checks_or_logs(checks_client):
    client, github, member, _ = checks_client
    member["status"] = "disabled"
    github.http = httpx.Client(
        transport=httpx.MockTransport(lambda _: pytest.fail("GitHub called"))
    )
    assert client.get(ROOT, params=PARAMS).status_code == 403
    assert client.get(f"{ROOT}/jobs/23/log", params=PARAMS).status_code == 403


def test_installation_backs_off_and_recovers(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    clock = SimpleNamespace(monotonic=lambda: 0.1)
    monkeypatch.setattr(pull_request_checks, "time", clock)
    calls = []

    def upstream(request):
        calls.append(request.url.path)
        if len(calls) == 1:
            return httpx.Response(403, headers={"Retry-After": "45"})
        if request.url.path.endswith("/pulls/1"):
            return httpx.Response(200, json=pull_request())
        return httpx.Response(200, json={"workflow_runs": []})

    github.http = httpx.Client(transport=httpx.MockTransport(upstream))
    first = client.get(ROOT, params=PARAMS)
    assert first.status_code == 429
    assert first.headers["Retry-After"] == "45"
    clock.monotonic = lambda: 12.5
    second = client.get(f"{ROOT}/jobs/23/log", params=PARAMS)
    assert second.status_code == 429
    assert second.headers["Retry-After"] == "33"
    assert len(calls) == 1
    clock.monotonic = lambda: 45.2
    assert client.get(ROOT, params=PARAMS).status_code == 200
    assert len(calls) == 3


def test_run_listing_falls_back_when_github_caps_search(monkeypatch):
    github = GitHubApp(Settings())
    runs = [{"id": i, "head_sha": "head"} for i in range(1001)]

    def list_runs(_actions, _path, _key, **params):
        return runs[:1000] if params else [*runs, {"id": 1001, "head_sha": "other"}]

    monkeypatch.setattr(Actions, "paginate", list_runs)
    assert Actions(github, 1, "octo/web-app").workflow_runs("head") == runs


def test_signed_storage_cannot_redirect_again(monkeypatch):
    calls = []

    def upstream(request):
        calls.append(request.url.host)
        if len(calls) == 1:
            return httpx.Response(302, headers={"Location": SIGNED_LOG})
        assert "Authorization" not in request.headers
        return httpx.Response(302, headers={"Location": "https://other.test/log"})

    github = GitHubApp(Settings(), httpx.Client(transport=httpx.MockTransport(upstream)))
    monkeypatch.setattr(github, "installation_token", lambda _: "installation-token")
    with pytest.raises(GitHubError, match="could not provide the job log"):
        Actions(github, 1, "octo/web-app").job_log(23)
    assert calls == ["api.github.com", "productionresultssa1.blob.core.windows.net"]
