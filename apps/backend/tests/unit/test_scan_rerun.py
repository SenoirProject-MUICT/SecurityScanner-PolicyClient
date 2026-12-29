"""Scanning a pull request again, against a fake GitHub behind the real client."""

import base64
import json
import re
import threading
import time
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.config import Settings
from policydesk_api.core.errors import CodedError
from policydesk_api.core.rate_limit import get_scan_again_limiter
from policydesk_api.integrations.github import GitHubApp
from policydesk_api.main import app
from policydesk_api.services import scan_rerun
from policydesk_api.services.scanner_setup_files import render_workflow
from tests.support.keys import app_key

HEAD = "c" * 40
PATH = ".github/workflows/skillscan.yml"
WORKFLOW = "on: pull_request\njobs: {}\n"
REPO = {
    "id": "repo",
    "workspace_id": "ws",
    "provider_repository_id": 45,
    "owner": "octo",
    "name": "skills",
    "full_name": "octo/skills",
    "html_url": "https://github.com/octo/skills",
    "connection_id": "conn",
    "is_linked": True,
}
REQUEST_ID = "11111111-1111-1111-1111-111111111111"
RERUN = "/actions/runs/99/rerun"


def ago(**delta) -> str:
    return (datetime.now(UTC) - timedelta(**delta)).strftime("%Y-%m-%dT%H:%M:%SZ")


class FakeGitHub:
    def __init__(self) -> None:
        self.permissions = {"metadata": "read", "actions": "write"}
        self.pull = {
            "state": "open",
            "created_at": ago(days=60),
            "head": {"sha": HEAD, "repo": {"id": 45}},
            "base": {"ref": "main"},
        }
        self.run = {
            "id": 99,
            "run_attempt": 1,
            "status": "completed",
            "created_at": ago(days=1),
            "head_sha": HEAD,
            "path": PATH,
            "workflow_id": 7,
            "repository": {"id": 45},
        }
        self.workflow_state = "active"
        self.files = {HEAD: WORKFLOW, "refs/heads/main": WORKFLOW}
        self.events: list[dict] = []
        self.rerun: httpx.Response | Exception = httpx.Response(201, json={})
        self.down = False
        self.reruns = 0
        self.token_requests: list[dict] = []
        self.before_rerun = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path, method = request.url.path, request.method
        if path == "/app":
            return httpx.Response(200, json={"permissions": {"actions": "write"}, "name": "z"})
        if path == "/app/installations/1":
            account = {"login": "octo", "type": "Organization"}
            body = {"id": 1, "account": account, "permissions": self.permissions}
            return httpx.Response(200, json=body)
        if path == "/app/installations/1/access_tokens":
            self.token_requests.append(json.loads(request.content))
            token = f"t{len(self.token_requests) - 1}"
            return httpx.Response(201, json={"token": token, "expires_at": "2099-01-01T00:00:00Z"})
        if self.down:
            return httpx.Response(502)
        assert path.startswith("/repos/octo/skills"), path
        path = path.removeprefix("/repos/octo/skills")
        granted = self.token_requests[int(request.headers["Authorization"].split()[-1][1:])]
        if method == "POST":
            assert path == RERUN
            assert granted == {"repository_ids": [45], "permissions": {"actions": "write"}}
            self.reruns += 1
            if self.before_rerun:
                self.before_rerun()
            if isinstance(self.rerun, Exception):
                raise self.rerun
            return self.rerun
        assert set(granted["permissions"].values()) == {"read"}
        if path == "":
            return httpx.Response(200, json={"id": 45, "default_branch": "main"})
        if path == "/pulls/7":
            return httpx.Response(200, json=self.pull)
        if path == "/actions/runs/99":
            return httpx.Response(200, json=self.run)
        if path == "/actions/workflows/7":
            return httpx.Response(200, json={"state": self.workflow_state})
        if path == f"/contents/{PATH}":
            text = self.files.get(request.url.params["ref"])
            if text is None:
                return httpx.Response(404)
            content = base64.b64encode(text.encode()).decode()
            sha = f"{abs(hash(text)) % 16**12:040x}"
            body = {"type": "file", "encoding": "base64", "content": content, "sha": sha}
            return httpx.Response(200, json=body)
        if re.fullmatch(r"/issues/7/events", path):
            return httpx.Response(200, json=self.events)
        raise AssertionError(f"Unexpected request {method} {path}")


class Admin:
    """Records the audit entries."""

    def __init__(self) -> None:
        self.entries: list[dict] = []

    def rpc(self, name, params):
        assert name == "record_audit_event"
        self.entries.append(params)
        return SimpleNamespace(execute=lambda: None)


def wait_until(true) -> None:
    for _ in range(500):
        if true():
            return
        time.sleep(0.01)
    raise AssertionError("never happened")


class World:
    def __init__(self, monkeypatch) -> None:
        self.github = FakeGitHub()
        self.admin = Admin()
        self.role = "owner"
        self.pr = {
            "id": REQUEST_ID,
            "repository_id": "repo",
            "number": 7,
            "state": "open",
        }
        self.repo = dict(REPO)
        self.connection = {"id": "conn", "status": "active", "installation_id": 1}
        self.scan = {
            "id": "scan",
            "head_sha": HEAD,
            "provider_run_id": 99,
            "run_attempt": 1,
            "workflow_path": PATH,
            "status": "completed",
            "advisory_reason": None,
            "created_at": ago(minutes=1),
            "started_at": None,
        }
        settings = Settings(
            _env_file=None,
            github_app_id="42",
            github_app_slug="z",
            github_app_client_id="id",
            github_app_client_secret="secret",
            github_app_webhook_secret="hook",
            github_app_private_key=app_key()[0],
        )
        app = GitHubApp(settings, httpx.Client(transport=httpx.MockTransport(self.github)))
        monkeypatch.setattr(scan_rerun, "get_github_app", lambda: app)
        monkeypatch.setattr(scan_rerun, "get_admin_client", lambda: self.admin)
        monkeypatch.setattr(scan_rerun, "require_security_admin_or_owner", lambda *_: None)
        store = scan_rerun.integrations
        # Like Postgres: any spelling of a UUID finds the row, which holds one of them.
        monkeypatch.setattr(
            store,
            "get_review_request_row",
            lambda _, request_id, workspace: {
                **self.pr,
                "id": request_id.lower(),
                "workspace_id": workspace.lower(),
            },
        )
        monkeypatch.setattr(store, "get_repository_row", lambda *_: self.repo)
        monkeypatch.setattr(store, "get_connection_row", lambda *_: self.connection)
        monkeypatch.setattr(scan_rerun.history, "latest_scan", lambda *_: self.scan)

    def press(self, name: str = "Alex", workspace: str = "ws", request: str = REQUEST_ID) -> dict:
        user = SimpleNamespace(id=name, name=name, supabase=None)
        return scan_rerun.scan_again(user, workspace, request, HEAD)

    def refused(self, **kwargs) -> CodedError:
        with pytest.raises(CodedError) as caught:
            self.press(**kwargs)
        return caught.value

    @property
    def outcomes(self) -> list[str]:
        return [entry["p_outcome"] for entry in self.admin.entries]


@pytest.fixture
def world(monkeypatch):
    scan_rerun.reset()
    get_scan_again_limiter.cache_clear()
    scan_rerun.get_scan_again_in_flight().clear()
    yield World(monkeypatch)
    scan_rerun.reset()
    get_scan_again_limiter.cache_clear()


@pytest.fixture
def rerun_client(monkeypatch, world):
    user = SimpleNamespace(id="Alex", name="Alex", supabase=None)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user)
    return TestClient(app, base_url="http://localhost")


@pytest.mark.parametrize("payload", [None, {}, {"headSha": "c" * 7}])
def test_route_requires_the_full_confirmed_head(rerun_client, world, payload):
    response = rerun_client.post(
        f"/api/v1/review-requests/{REQUEST_ID}/scan-again?workspace_id=ws", json=payload
    )

    assert response.status_code == 422
    assert world.github.reruns == 0
    assert world.admin.entries == []


def test_route_refuses_if_a_newer_commit_finished_before_confirmation(rerun_client, world):
    newer = "d" * 40
    set_scan(world, head_sha=newer)
    set_pull(world, head={"sha": newer, "repo": {"id": 45}})
    set_run(world, head_sha=newer)
    world.github.files[newer] = WORKFLOW

    response = rerun_client.post(
        f"/api/v1/review-requests/{REQUEST_ID}/scan-again?workspace_id=ws", json={"headSha": HEAD}
    )

    assert response.status_code == 409
    assert response.json()["code"] == "head_changed"
    assert world.github.reruns == 0
    assert world.admin.entries == []


def test_it_asks_github_to_run_the_latest_run_again_and_records_who(world):
    result = world.press()

    assert result == {
        "startedBy": "Alex",
        "headSha": HEAD,
        "runId": 99,
        "attempt": 2,
        "url": "https://github.com/octo/skills/actions/runs/99",
    }
    assert world.github.reruns == 1
    assert world.outcomes == ["started", "succeeded"]
    entry = world.admin.entries[-1]
    assert entry["p_action"] == "scanner.rerun_requested"
    assert entry["p_target_label"] == "skills #7"
    assert entry["p_details"] == {
        "repository": "octo/skills",
        "number": 7,
        "head_sha": HEAD,
        "run_id": 99,
        "attempt": 2,
    }
    assert "t1" not in json.dumps(world.admin.entries)  # no tokens


def set_pr(world, **changes):
    world.pr |= changes


def set_scan(world, **changes):
    world.scan |= changes


def set_run(world, **changes):
    world.github.run |= changes


def set_pull(world, **changes):
    world.github.pull |= changes


GATE = render_workflow(scanner_sha="a" * 40, mode="pr", default_branch="main", app_id=42)


def gate(world, text=GATE, event="pull_request"):
    world.github.files = {HEAD: text, "refs/heads/main": text}
    set_run(world, event=event)


def retarget(world):
    world.github.events = [{"event": "base_ref_changed", "created_at": ago(hours=1)}]


REFUSALS = {
    "disconnected": ("repository_disconnected", lambda w: w.repo.update(is_linked=False)),
    "suspended": ("repository_disconnected", lambda w: w.connection.update(status="suspended")),
    "never_scanned": ("no_scan", lambda w: setattr(w, "scan", None)),
    "still_scanning": ("already_running", lambda w: set_scan(w, status="pending")),
    "closed_record": ("pr_closed", lambda w: set_pr(w, state="merged")),
    "closed_on_github": ("pr_closed", lambda w: set_pull(w, state="closed")),
    "newer_commit": ("head_changed", lambda w: set_pull(w, head={"sha": "d" * 40})),
    "old_fork": ("fork", lambda w: set_scan(w, advisory_reason="fork")),
    "old_base": ("base_changed", lambda w: set_scan(w, advisory_reason="base_changed")),
    "live_fork": ("fork", lambda w: set_pull(w, head={"sha": HEAD, "repo": {"id": 46}})),
    "live_workflow": (
        "workflow_changed",
        lambda w: w.github.files.update({"refs/heads/main": "on: push\njobs: {}\n"}),
    ),
    "retargeted": ("base_changed", retarget),
    # Lasting causes an import records as "workflow_changed" with equal files on both branches.
    "edited_gate": (
        "workflow_changed",
        lambda w: gate(w, GATE.replace("APP_ID:", "OTHER: 1\n          APP_ID:")),
    ),
    "gate_other_event": ("workflow_changed", lambda w: gate(w, event="pull_request_review")),
    "too_old": ("run_too_old", lambda w: set_run(w, created_at=ago(days=30, minutes=1))),
    "too_many_runs": ("run_limit", lambda w: set_run(w, run_attempt=51)),
    "running": ("already_running", lambda w: set_run(w, status="queued")),
    "other_commit": ("run_missing", lambda w: set_run(w, head_sha="d" * 40)),
    "workflow_off": (
        "workflow_off",
        lambda w: setattr(w.github, "workflow_state", "disabled_manually"),
    ),
    "no_permission": ("permission_missing", lambda w: w.github.permissions.pop("actions")),
    "github_down": ("github_unavailable", lambda w: setattr(w.github, "down", True)),
}


@pytest.mark.parametrize("case", REFUSALS)
def test_a_refusal_has_a_code_and_starts_nothing(world, case):
    code, arrange = REFUSALS[case]
    arrange(world)

    refused = world.refused()

    assert refused.code == code
    assert world.github.reruns == 0
    assert world.admin.entries == []


def test_a_run_of_just_under_30_days_and_50_runs_can_still_be_run_again(world):
    set_run(world, created_at=ago(days=29, hours=23), run_attempt=50)

    assert world.press()["attempt"] == 51


def test_the_stalled_scan_threshold_is_30_minutes():
    assert scan_rerun.STALLED_AFTER == timedelta(minutes=30)


def test_a_scan_still_scanning_after_30_minutes_can_be_run_again(world):
    # The webhook never came: GitHub finished the run, but the scan row is still pending.
    set_scan(world, status="pending", created_at=ago(minutes=30, seconds=1), started_at=None)

    assert world.press()["attempt"] == 2
    assert world.github.reruns == 1


def test_a_scan_scanning_for_29m59s_cannot_be_run_again(world):
    set_scan(world, status="pending", created_at=ago(minutes=29, seconds=59), started_at=None)

    assert world.refused().code == "already_running"
    assert world.github.reruns == 0


def test_a_scan_uses_started_at_over_created_at_for_the_stall_timeout(world):
    set_scan(world, status="pending", created_at=ago(hours=2), started_at=ago(minutes=10))
    assert world.refused().code == "already_running"

    set_scan(world, status="pending", created_at=ago(minutes=5), started_at=ago(minutes=31))
    assert world.press()["attempt"] == 2


def test_missing_permission_links_to_where_it_is_accepted(world):
    world.github.permissions.pop("actions")

    refused = world.refused()

    assert refused.detail == (
        "Zentra can\u2019t start scans yet. A GitHub owner of octo must accept the Actions permission."
    )
    assert refused.url.endswith("/organizations/octo/settings/installations/1")


@pytest.mark.parametrize(
    ("status", "message", "code"),
    [
        (403, "Resource not accessible by integration", "permission_missing"),
        (403, "This workflow is already running", "already_running"),
        (
            403,
            "Unable to retry this workflow run because it was created over a month ago",
            "run_too_old",
        ),
        (403, "You've reached the maximum number of re-runs", "run_limit"),
        (422, "Workflow is disabled", "workflow_off"),
        (422, "Something else", "github_refused"),
        (429, "API rate limit exceeded", "github_busy"),
    ],
)
def test_a_refusal_from_github_is_named_and_recorded_as_failed(world, status, message, code):
    world.github.rerun = httpx.Response(status, json={"message": message})

    assert world.refused().code == code
    assert world.outcomes == ["started", "failed"]
    # Nothing started, so the person may press again at once.
    world.github.rerun = httpx.Response(201, json={})
    assert world.press()["attempt"] == 2


@pytest.mark.parametrize(
    "answer",
    [
        httpx.ReadTimeout("slow"),
        httpx.DecodingError("unreadable"),
        httpx.Response(408),
        httpx.Response(408, headers={"x-ratelimit-remaining": "0"}),
        httpx.Response(500),
        httpx.Response(200, json={}),
    ],
)
def test_no_clear_answer_is_never_reported_as_not_started(world, answer):
    world.github.rerun = answer

    refused = world.refused()

    assert (refused.code, refused.status_code) == ("no_answer", 504)
    assert "may have started" in refused.detail
    assert world.github.reruns == 1  # not retried
    assert world.outcomes == ["started"]  # the outcome stays unknown
    # A second press does not start another one blindly.
    assert world.refused(name="Priya").code == "no_answer"
    assert world.github.reruns == 1


def test_github_rate_limit_on_rerun_passes_retry_after(world):
    world.github.rerun = httpx.Response(
        429,
        json={"message": "API rate limit exceeded"},
        headers={"retry-after": "120"},
    )

    refused = world.refused()

    assert (refused.code, refused.status_code) == ("github_busy", 429)
    assert refused.headers["Retry-After"] == "120"
    assert world.outcomes == ["started", "failed"]


def test_non_default_target_branch_workflow_mismatch_is_refused(world):
    set_pull(world, base={"ref": "release"})
    world.github.files["refs/heads/release"] = "on: push\njobs: {}\n"

    refused = world.refused()

    assert refused.code == "workflow_changed"
    assert world.github.reruns == 0


def test_one_press_a_minute_for_a_pull_request(world, monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(scan_rerun, "monotonic", lambda: now[0])
    world.press()

    refused = world.refused(name="Priya")
    assert (refused.code, refused.detail) == ("already_started", "Alex already started this scan.")

    now[0] += 61
    set_run(world, run_attempt=2)
    assert world.press(name="Priya")["attempt"] == 3


def test_two_people_at_the_same_time_start_one_scan(world):
    entered, release = threading.Event(), threading.Event()
    world.github.before_rerun = lambda: (entered.set(), release.wait(5))
    results: dict[str, object] = {}

    def press(name):
        try:
            results[name] = world.press(name)
        except CodedError as error:
            results[name] = error

    first = threading.Thread(target=press, args=("Alex",))
    first.start()
    assert entered.wait(5)
    second = threading.Thread(target=press, args=("Priya",))
    second.start()
    release.set()
    first.join(5)
    second.join(5)

    assert results["Alex"]["attempt"] == 2
    assert results["Priya"].detail == "Alex already started this scan."
    assert world.github.reruns == 1


def test_twenty_an_hour_for_a_workspace_and_then_the_wait_is_said(world):
    for _ in range(20):
        world.press(request=str(uuid4()))

    refused = world.refused(request=str(uuid4()))

    assert (refused.code, refused.status_code) == ("too_many_scans", 429)
    assert refused.detail == "20 scans in the last hour. Try again in 60 minutes."
    assert int(refused.headers["Retry-After"]) > 3500
    assert world.github.reruns == 20
    # Another workspace has its own count.
    assert world.press(workspace="other", request=str(uuid4()))["attempt"] == 2


def test_parallel_presses_cannot_pass_the_hourly_limit(world):
    refused: list[str] = []

    def press():
        try:
            world.press(name=str(uuid4()), request=str(uuid4()))
        except CodedError as error:
            refused.append(error.code)

    threads = [threading.Thread(target=press) for _ in range(30)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)

    assert world.github.reruns == 20
    assert refused == ["too_many_scans"] * 10


def test_a_press_that_started_nothing_does_not_use_up_the_hour(world):
    world.github.workflow_state = "disabled_manually"
    for _ in range(25):
        assert world.refused().code == "workflow_off"
    world.github.workflow_state = "active"

    assert world.press()["attempt"] == 2


def test_another_spelling_of_an_id_is_the_same_pull_request_and_workspace(world):
    lower = "abcdefab-1111-1111-1111-111111111111"
    world.press(request=lower)

    assert world.refused(request=lower.upper()).code == "already_started"
    for _ in range(19):
        world.press(request=str(uuid4()))
    assert world.refused(workspace="WS", request=str(uuid4())).code == "too_many_scans"
    assert {entry["p_workspace_id"] for entry in world.admin.entries} == {"ws"}


def test_one_person_cannot_pile_up_waiting_presses(world):
    entered, release = threading.Event(), threading.Event()
    world.github.before_rerun = lambda: (entered.set(), release.wait(5))
    threads = [threading.Thread(target=world.press)]
    threads[0].start()
    assert entered.wait(5)
    waiting = threading.Thread(target=lambda: pytest.raises(CodedError, world.press))
    waiting.start()
    threads.append(waiting)
    wait_until(lambda: scan_rerun.get_scan_again_in_flight()._active.get("Alex") == 2)

    refused = world.refused()

    release.set()
    for thread in threads:
        thread.join(5)
    assert (refused.code, refused.status_code) == ("try_again", 429)


def test_a_press_that_stops_waiting_does_not_say_the_scan_started(world, monkeypatch):
    monkeypatch.setattr(scan_rerun, "FIRST_PRESS_WAIT_SECONDS", 0.05)
    entered, release = threading.Event(), threading.Event()
    world.github.before_rerun = lambda: (entered.set(), release.wait(5))
    first = threading.Thread(target=world.press)
    first.start()
    assert entered.wait(5)

    refused = world.refused(name="Priya")

    release.set()
    first.join(5)
    assert (refused.code, refused.status_code) == ("try_again", 409)
    assert "already" not in refused.detail


def test_someone_removed_while_the_press_is_checked_starts_nothing(world, monkeypatch):
    calls = []

    def role(*_):
        calls.append(1)
        if len(calls) > 1:
            raise HTTPException(status_code=403, detail="Removed.")

    monkeypatch.setattr(scan_rerun, "require_security_admin_or_owner", role)

    with pytest.raises(HTTPException) as caught:
        world.press()

    assert caught.value.status_code == 403
    assert world.github.reruns == 0 and world.admin.entries == []


@pytest.mark.parametrize("reason", ["workflow_changed", "workflow_only_on_branch"])
def test_a_workflow_since_merged_to_the_default_branch_can_be_scanned_again(world, reason):
    set_scan(world, advisory_reason=reason)

    assert world.press()["attempt"] == 2


def test_the_generated_two_job_workflow_can_be_scanned_again(world):
    gate(world)

    assert world.press()["attempt"] == 2
