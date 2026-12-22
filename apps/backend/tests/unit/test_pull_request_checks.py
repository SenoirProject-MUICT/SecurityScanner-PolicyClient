import threading
import time
from base64 import b64encode
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import AuthenticatedUser, get_current_user
from policydesk_api.core import permissions
from policydesk_api.core.config import Settings
from policydesk_api.integrations import github_actions
from policydesk_api.integrations.github import GitHubApp, GitHubError
from policydesk_api.integrations.github_actions import (
    LOG_EDGE_BYTES,
    TRUNCATION_MARKER,
    Actions,
    _log_text,
)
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
            assert request.url.params["filter"] == "latest"
            next_url = f"{github.api_url}{GH_REPO}{path}?page=2&filter=latest"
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


def _client(upstream):
    return httpx.Client(transport=httpx.MockTransport(upstream))


def _actions(upstream, monkeypatch, installation_id=1):
    github = GitHubApp(Settings(), _client(upstream))
    monkeypatch.setattr(github, "installation_token", lambda _: "installation-token")
    return Actions(github, installation_id, "octo/web-app")


def _workflow_response(source: bytes) -> httpx.Response:
    return httpx.Response(200, json={"content": b64encode(source).decode(), "encoding": "base64"})


def test_alias_bomb_workflows_are_ignored(monkeypatch):
    bomb = (
        b"x: &a [{uses: SecurityScanner-Scanner/action@v1}]\n"
        b"jobs:\n  one:\n    steps: *a\n  two:\n    steps: *a\n"
    )
    actions = _actions(lambda _: _workflow_response(bomb), monkeypatch)
    assert actions.scanner_job_names(".github/workflows/bomb.yml", "sha-bomb") == frozenset()


def test_scanner_job_names_are_cached_per_commit(monkeypatch):
    calls = []

    def upstream(request):
        calls.append(request.url.params["ref"])
        return _workflow_response(
            b"jobs:\n  scan:\n    steps:\n      - uses: SecurityScanner-Scanner/action@v1\n"
        )

    actions = _actions(upstream, monkeypatch)
    path = ".github/workflows/scan.yml"
    assert actions.scanner_job_names(path, "sha-cache-1") == {"scan"}
    assert actions.scanner_job_names(path, "sha-cache-1") == {"scan"}
    assert calls == ["sha-cache-1"]
    assert actions.scanner_job_names(path, "sha-cache-2") == {"scan"}
    assert calls == ["sha-cache-1", "sha-cache-2"]


def _endless_pages(upstream_for_page):
    """GitHub-like responses where every page links to one more page."""

    def upstream(request):
        path = request.url.path.removeprefix(GH_REPO)
        page = int(request.url.params.get("page", "1"))
        if path == "/pulls/1":
            return httpx.Response(200, json=pull_request())
        body = upstream_for_page(path, page)
        if body is None:
            return httpx.Response(404)
        if body.pop("last", False) or not any(body.values()):
            return httpx.Response(200, json=body)
        link = f'<{request.url.copy_set_param("page", page + 1)}>; rel="next"'
        return httpx.Response(200, headers={"Link": link}, json=body)

    return upstream


def test_runs_stop_at_the_limit_and_report_too_many(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(github_actions, "MAX_RUNS", 150)
    pages = []

    def page_body(path, page):
        if path == "/actions/runs":
            pages.append(page)
            return {
                "workflow_runs": [
                    {"id": page * 1000 + i, "name": "CI", "status": "completed", "path": ""}
                    for i in range(100)
                ]
            }
        return {"jobs": []}

    github.http = _client(_endless_pages(page_body))
    body = client.get(ROOT, params=PARAMS).json()
    assert body["too_many_runs"] is True
    assert len(body["runs"]) == 150
    assert max(pages) == 2


def test_jobs_stop_at_the_limit_and_report_too_many(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(github_actions, "MAX_JOBS_PER_RUN", 150)
    pages = []

    def page_body(path, page):
        if path == "/actions/runs":
            return {
                "workflow_runs": [{"id": 1, "name": "CI", "status": "completed", "path": ""}],
                "last": True,
            }
        pages.append(page)
        return {
            "jobs": [
                {"id": page * 1000 + i, "name": "job", "status": "completed"} for i in range(100)
            ]
        }

    github.http = _client(_endless_pages(page_body))
    body = client.get(ROOT, params=PARAMS).json()
    assert body["too_many_runs"] is False
    (run,) = body["runs"]
    assert run["too_many_jobs"] is True
    assert len(run["jobs"]) == 150
    assert max(pages) == 2


def test_log_text_stops_reading_at_the_byte_cap():
    pulled = []

    def endless():
        while True:
            pulled.append(1)
            yield b"A" * 1024

    text, truncated = _log_text(endless(), max_bytes=10 * 1024, edge_bytes=4 * 1024)
    assert truncated
    assert len(pulled) <= 11
    # The tail of a capped download is not the real end of the log, so only the head is kept.
    assert text == "A" * 4 * 1024 + TRUNCATION_MARKER.decode()


def test_job_log_download_is_capped(monkeypatch):
    monkeypatch.setattr(github_actions, "LOG_MAX_BYTES", 3 * 1024 * 1024)
    pulled = []

    class Endless(httpx.SyncByteStream):
        def __iter__(self):
            while True:
                pulled.append(1)
                yield b"A" * 1024 * 1024

    def upstream(request):
        if request.url.host == "api.github.com":
            return httpx.Response(302, headers={"Location": SIGNED_LOG})
        return httpx.Response(200, stream=Endless())

    text, truncated = _actions(upstream, monkeypatch).job_log(23)
    assert truncated
    assert len(pulled) <= 4
    assert text == "A" * LOG_EDGE_BYTES + TRUNCATION_MARKER.decode()


class Gate:
    """Holds log downloads open until released, and tells the test when each one started."""

    def __init__(self):
        self.release = threading.Event()
        self.started = threading.Semaphore(0)

    def stream(self):
        gate = self

        class Blocked(httpx.SyncByteStream):
            def __iter__(self):
                gate.started.release()
                gate.release.wait(10)
                yield b"log"

        return Blocked()


def _log_upstream(gate):
    def upstream(request):
        if request.url.host != "api.github.com":
            return httpx.Response(200, stream=gate.stream())
        path = request.url.path.removeprefix(GH_REPO)
        if path == "/pulls/1":
            return httpx.Response(200, json=pull_request())
        if path == "/actions/runs":
            return httpx.Response(200, json={"workflow_runs": []})
        if path == "/actions/jobs/23":
            return httpx.Response(
                200, json={"status": "completed", "head_sha": "head-sha", "run_id": 3}
            )
        return httpx.Response(302, headers={"Location": SIGNED_LOG})

    return upstream


def _download_in_thread(client, results):
    thread = threading.Thread(
        target=lambda: results.append(client.get(f"{ROOT}/jobs/23/log", params=PARAMS))
    )
    thread.start()
    return thread


def test_a_log_download_does_not_hold_the_installation_lock(checks_client):
    client, github, _, _ = checks_client
    gate = Gate()
    github.http = _client(_log_upstream(gate))
    results = []
    thread = _download_in_thread(client, results)
    try:
        assert gate.started.acquire(timeout=5)
        reads = pull_request_checks._installation_reads(github, 1)
        assert reads.lock.acquire(blocking=False), "download holds the installation lock"
        reads.lock.release()
        assert client.get(ROOT, params=PARAMS).status_code == 200
    finally:
        gate.release.set()
        thread.join(10)
    assert results[0].status_code == 200


@pytest.mark.parametrize(
    ("user_limit", "installation_limit"), [(2, 10), (10, 2)], ids=["per-user", "per-installation"]
)
def test_log_downloads_are_limited_and_refused_without_queueing(
    checks_client, monkeypatch, user_limit, installation_limit
):
    client, github, _, _ = checks_client
    monkeypatch.setattr(pull_request_checks, "LOG_USER_LIMIT", user_limit)
    monkeypatch.setattr(pull_request_checks, "LOG_INSTALLATION_LIMIT", installation_limit)
    gate = Gate()
    github.http = _client(_log_upstream(gate))
    results = []
    threads = [_download_in_thread(client, results) for _ in range(2)]
    try:
        assert gate.started.acquire(timeout=5) and gate.started.acquire(timeout=5)
        refused = client.get(f"{ROOT}/jobs/23/log", params=PARAMS)
        assert refused.status_code == 429
        assert int(refused.headers["Retry-After"]) >= 1
        # Checks are not log downloads and are never refused by the download limit.
        assert client.get(ROOT, params=PARAMS).status_code == 200
    finally:
        gate.release.set()
        for thread in threads:
            thread.join(10)
    assert sorted(r.status_code for r in results) == [200, 200]
    # Finished downloads give their slots back.
    assert client.get(f"{ROOT}/jobs/23/log", params=PARAMS).status_code == 200


def test_concurrent_checks_for_one_pull_request_share_one_github_read(checks_client):
    client, github, _, _ = checks_client
    release, entered = threading.Event(), threading.Event()
    pulls = []

    def upstream(request):
        path = request.url.path.removeprefix(GH_REPO)
        if path == "/pulls/1":
            pulls.append(1)
            entered.set()
            release.wait(10)
            return httpx.Response(200, json=pull_request())
        return httpx.Response(200, json={"workflow_runs": []})

    github.http = _client(upstream)
    results = []
    threads = [
        threading.Thread(target=lambda: results.append(client.get(ROOT, params=PARAMS)))
        for _ in range(1 + pull_request_checks.MAX_FLIGHT_WAITERS)
    ]
    try:
        threads[0].start()
        assert entered.wait(5)
        for thread in threads[1:]:
            thread.start()
        release.wait(0.3)  # Let the others reach the in-flight read before it finishes.
    finally:
        release.set()
        for thread in threads:
            thread.join(10)
    assert [r.status_code for r in results] == [200] * len(threads)
    assert len(pulls) == 1


def _blocked_checks_upstream(release, entered):
    def upstream(request):
        if request.url.path.removeprefix(GH_REPO) == "/pulls/1":
            entered.release()
            release.wait(10)
            return httpx.Response(200, json=pull_request())
        return httpx.Response(200, json={"workflow_runs": []})

    return upstream


def _wait_until(condition):
    deadline = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < deadline, "condition never became true"
        time.sleep(0.01)


def test_checks_reads_refuse_extra_waiters_instead_of_holding_threads(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(pull_request_checks, "MAX_FLIGHT_WAITERS", 1)
    release, entered = threading.Event(), threading.Semaphore(0)
    github.http = _client(_blocked_checks_upstream(release, entered))
    reads = pull_request_checks._installation_reads(github, 1)
    results = []
    threads = [
        threading.Thread(target=lambda: results.append(client.get(ROOT, params=PARAMS)))
        for _ in range(2)
    ]
    try:
        threads[0].start()
        assert entered.acquire(timeout=5)
        threads[1].start()
        _wait_until(lambda: sum(f.waiters for f in reads.flights.values()) == 1)
        refused = client.get(ROOT, params=PARAMS)
        assert refused.status_code == 429
        assert int(refused.headers["Retry-After"]) >= 1
    finally:
        release.set()
        for thread in threads:
            thread.join(10)
    assert [r.status_code for r in results] == [200, 200]


def test_checks_reads_per_installation_are_limited(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(pull_request_checks, "CHECKS_INSTALLATION_LIMIT", 1)
    release, entered = threading.Event(), threading.Semaphore(0)
    github.http = _client(_blocked_checks_upstream(release, entered))
    results = []
    thread = threading.Thread(target=lambda: results.append(client.get(ROOT, params=PARAMS)))
    try:
        thread.start()
        assert entered.acquire(timeout=5)
        other = client.get("/api/v1/review-requests/other-pr/checks", params=PARAMS)
        assert other.status_code == 429
        assert int(other.headers["Retry-After"]) >= 1
    finally:
        release.set()
        thread.join(10)
    assert results[0].status_code == 200
    assert client.get("/api/v1/review-requests/other-pr/checks", params=PARAMS).status_code == 200


def test_checks_reads_are_limited_across_installations(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(pull_request_checks, "CHECKS_GLOBAL_LIMIT", 1)
    release, entered = threading.Event(), threading.Semaphore(0)
    github.http = _client(_blocked_checks_upstream(release, entered))
    results = []
    thread = threading.Thread(target=lambda: results.append(client.get(ROOT, params=PARAMS)))
    try:
        thread.start()
        assert entered.acquire(timeout=5)
        other = client.get("/api/v1/review-requests/other-pr/checks", params=PARAMS)
        assert other.status_code == 429
        assert int(other.headers["Retry-After"]) >= 1
    finally:
        release.set()
        thread.join(10)
    assert results[0].status_code == 200
    assert client.get("/api/v1/review-requests/other-pr/checks", params=PARAMS).status_code == 200


def test_log_downloads_are_limited_across_installations(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(pull_request_checks, "LOG_GLOBAL_LIMIT", 1)
    gate = Gate()
    github.http = _client(_log_upstream(gate))
    results = []
    thread = _download_in_thread(client, results)
    try:
        assert gate.started.acquire(timeout=5)
        assert client.get(f"{ROOT}/jobs/23/log", params=PARAMS).status_code == 429
    finally:
        gate.release.set()
        thread.join(10)
    assert results[0].status_code == 200


def test_a_run_without_name_or_status_does_not_hide_the_other_runs(checks_client):
    client, github, _, _ = checks_client

    def upstream(request):
        path = request.url.path.removeprefix(GH_REPO)
        if path == "/pulls/1":
            return httpx.Response(200, json=pull_request())
        if path == "/actions/runs":
            return httpx.Response(
                200,
                json={
                    "workflow_runs": [
                        {"id": 1, "name": None, "display_title": "Fix the bug", "status": None},
                        {"id": 2, "status": "completed"},
                        {"id": 3, "name": "CI", "status": "completed"},
                    ]
                },
            )
        return httpx.Response(200, json={"jobs": []})

    github.http = _client(upstream)
    response = client.get(ROOT, params=PARAMS)
    assert response.status_code == 200, response.text
    named, unnamed, normal = response.json()["runs"]
    assert (named["name"], named["status"]) == ("Fix the bug", "unknown")
    assert unnamed["name"] == "Workflow run"
    assert normal["name"] == "CI"


def test_a_secondary_rate_limit_in_a_streamed_log_error_backs_off(checks_client):
    client, github, _, _ = checks_client
    calls = []

    def upstream(request):
        path = request.url.path.removeprefix(GH_REPO)
        calls.append(path)
        if path == "/pulls/1":
            return httpx.Response(200, json=pull_request())
        if path == "/actions/jobs/23":
            return httpx.Response(
                200, json={"status": "completed", "head_sha": "head-sha", "run_id": 3}
            )
        # No Retry-After and X-RateLimit-Remaining is not 0: only the body says it is a limit.
        # Like a real streamed response, the body is not read until the client asks for it.
        body = b'{"message": "You have exceeded a secondary rate limit. Please wait."}'

        class Body(httpx.SyncByteStream):
            def __iter__(self):
                yield body

        return httpx.Response(403, headers={"X-RateLimit-Remaining": "100"}, stream=Body())

    github.http = _client(upstream)
    first = client.get(f"{ROOT}/jobs/23/log", params=PARAMS)
    assert first.status_code == 429, first.text
    count = len(calls)
    assert client.get(ROOT, params=PARAMS).status_code == 429
    assert len(calls) == count


def test_a_late_request_uses_the_snapshot_the_leader_just_cached():
    reads = pull_request_checks.InstallationReads()
    key = ("workspace", "pr", "head", None, None)
    snapshot = pull_request_checks.PullRequestChecks(head_sha="head-sha", runs=[])
    reads.checks[key] = (time.monotonic() + 100, snapshot)
    # No flight is left and the cache is fresh, so there is nothing to read from GitHub: the
    # actions and target are never touched.
    result = pull_request_checks._shared_read(reads, key, None, None, None, None)  # type: ignore[arg-type]
    assert result is snapshot
    assert not reads.flights


def test_the_global_log_slot_is_held_before_the_github_metadata_reads(checks_client, monkeypatch):
    client, github, _, _ = checks_client
    monkeypatch.setattr(pull_request_checks, "LOG_GLOBAL_LIMIT", 1)
    release, entered = threading.Event(), threading.Semaphore(0)
    gate = Gate()
    gate.release.set()
    normal = _log_upstream(gate)
    pulls = []

    def upstream(request):
        if request.url.path.removeprefix(GH_REPO) == "/pulls/1":
            pulls.append(1)
            if len(pulls) == 1:
                entered.release()
                release.wait(10)
        return normal(request)

    github.http = _client(upstream)
    results = []
    thread = _download_in_thread(client, results)
    try:
        # The first request is still reading the pull request: no download has started yet.
        assert entered.acquire(timeout=5)
        refused = client.get(f"{ROOT}/jobs/23/log", params=PARAMS)
        assert refused.status_code == 429
        assert len(pulls) == 1
    finally:
        release.set()
        thread.join(10)
    assert results[0].status_code == 200
