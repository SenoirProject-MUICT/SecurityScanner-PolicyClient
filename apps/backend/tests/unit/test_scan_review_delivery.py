"""Sending a recorded review decision to GitHub, against a fake GitHub behind the real client."""

import base64
import json
import re

import httpx
import pytest

from policydesk_api.core.config import Settings
from policydesk_api.integrations.github import GitHubApp
from policydesk_api.services import scan_review_delivery as delivery
from policydesk_api.services.scanner_setup_files import render_workflow

HEAD = "c" * 40
APP = 4242
PATH = ".github/workflows/skillscan.yml"
REPO = {
    "id": "repo",
    "workspace_id": "ws",
    "provider_repository_id": 45,
    "owner": "octo",
    "name": "skills",
    "connection_id": "conn",
    "is_linked": True,
}
GRANTED = {"metadata": "read", "checks": "write", "actions": "write"}


def _workflow(app_id=APP) -> str:
    return render_workflow(scanner_sha="a" * 40, mode="pr", default_branch="main", app_id=app_id)


AREAS = {
    "/pulls": "pull_requests",
    "/contents": "contents",
    "/commits": "checks",
    "/check-runs": "checks",
    "/actions": "actions",
    "/git": "contents",
    "/compare": "contents",
}


def stamp(run_id: int, attempt: int) -> str:
    # Later runs and later attempts start later.
    return f"2026-12-24T{run_id % 24:02d}:{attempt:02d}:00Z"


def scanner_run(run_id: int, attempt: int = 1, **changes) -> dict:
    return {
        "id": run_id,
        "run_attempt": attempt,
        "run_started_at": stamp(run_id, attempt),
        "event": "pull_request",
        "path": PATH,
        "head_sha": HEAD,
        "head_repository": {"id": 45},
        **changes,
    }


def ran(run_id: int, attempt: int, **changes) -> dict:
    """A scan job that ran in this attempt."""
    job = {"id": run_id * 10, "name": "scan", "status": "completed", "conclusion": "failure"}
    return job | {"run_attempt": attempt, "started_at": stamp(run_id, attempt)} | changes


class FakeGitHub:
    def __init__(self) -> None:
        self.checks: list[dict] = []
        self.jobs = [
            {"id": 500, "name": "scan", "status": "completed", "conclusion": "success"},
            {"id": 501, "name": "decision", "status": "completed", "conclusion": "failure"},
        ]
        self.run_status = "completed"
        self.run_created_at = None
        self.runs: list[dict] = []  # what GitHub lists for the commit
        self.attempts: dict[tuple[int, int], list[dict]] = {}  # (run, attempt) -> its jobs
        self.runs_error = None
        self.pull = {"state": "open", "head": {"sha": HEAD}, "base": {"ref": "main"}}
        self.pulls_at_head: list[dict] = []
        self.tip = "e" * 40  # the target branch now; the scan saw the same commit
        self.compare = httpx.Response(200, json={"status": "ahead"})
        self.compared: list[str] = []
        self.notices = [
            {"title": "zentra-base-ref", "message": "main"},
            {"title": "zentra-base-sha", "message": self.tip},
        ]
        self.workflow = _workflow()
        self.permissions = dict(GRANTED)
        self.app_permissions = dict(GRANTED)
        self.writes: list[tuple[str, str]] = []
        self.token_requests: list[dict] = []
        self.denied: list[str] = []
        self.rerun_response = httpx.Response(201, json={})
        self.down = False
        self.on_check_write = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path, method = request.url.path, request.method
        if path == "/app":
            return httpx.Response(200, json={"permissions": self.app_permissions})
        if path == "/app/installations/1":
            account = {"login": "octo", "type": "Organization"}
            return httpx.Response(
                200, json={"id": 1, "account": account, "permissions": self.permissions}
            )
        if path == "/app/installations/1/access_tokens":
            self.token_requests.append(json.loads(request.content))
            token = f"t{len(self.token_requests) - 1}"
            return httpx.Response(201, json={"token": token, "expires_at": "2099-01-01T00:00:00Z"})
        if self.down:
            return httpx.Response(502, json={"message": "Bad gateway"})
        base = "/repos/octo/skills"
        if path == base:  # the repository itself needs only metadata, which every token has
            return httpx.Response(200, json={"id": 45, "default_branch": "main"})
        assert path.startswith(base), path
        path = path.removeprefix(base)
        # As GitHub does: a token may only do what its permissions say, on a private repository.
        token = request.headers["Authorization"].split()[-1]
        granted = self.token_requests[int(token.removeprefix("t"))]["permissions"]
        area = next(area for prefix, area in AREAS.items() if path.startswith(prefix))
        if granted.get(area) not in ({"write"} if method != "GET" else {"read", "write"}):
            self.denied.append(f"{method} {path}")
            return httpx.Response(403, json={"message": "Resource not accessible by integration"})
        if method != "GET":
            self.writes.append((method, path))
        if path == "/pulls/7":
            return httpx.Response(200, json=self.pull)
        if path == f"/contents/{PATH}":
            content = base64.b64encode(self.workflow.encode()).decode()
            return httpx.Response(
                200, json={"type": "file", "encoding": "base64", "content": content}
            )
        if path == f"/commits/{HEAD}/check-runs":
            name = request.url.params.get("check_name")
            named = [item for item in self.checks if item.get("name") == name]
            return httpx.Response(200, json={"check_runs": named})
        if path == "/actions/runs":
            assert request.url.params["head_sha"] == HEAD
            if self.runs_error:
                return self.runs_error
            return httpx.Response(200, json={"workflow_runs": self.runs})
        if attempt := re.fullmatch(r"/actions/runs/(\d+)/attempts/(\d+)", path):
            return httpx.Response(200, json=scanner_run(int(attempt[1]), int(attempt[2])))
        listed = re.fullmatch(r"/actions/runs/(\d+)/attempts/(\d+)/jobs", path)
        if listed and (key := (int(listed[1]), int(listed[2]))) in self.attempts:
            return httpx.Response(200, json={"jobs": self.attempts[key]})
        if path == "/actions/runs/99":
            run = {"id": 99, "status": self.run_status, "created_at": self.run_created_at}
            return httpx.Response(200, json=run)
        if path == f"/commits/{HEAD}/pulls":
            return httpx.Response(200, json=self.pulls_at_head)
        if path.startswith("/git/ref/heads/"):
            return httpx.Response(200, json={"object": {"sha": self.tip}})
        if path.startswith("/compare/"):
            self.compared.append(path.removeprefix("/compare/"))
            if isinstance(self.compare, Exception):
                raise self.compare
            return self.compare
        if path == "/actions/runs/99/attempts/1/jobs":
            return httpx.Response(200, json={"jobs": self.jobs})
        if path == "/check-runs/500/annotations":
            return httpx.Response(200, json=self.notices)
        if path == "/actions/runs/99/jobs":
            return httpx.Response(200, json={"jobs": self.jobs})
        if path == "/check-runs" and method == "POST":
            body = json.loads(request.content)
            self.checks.append({"id": 900 + len(self.checks), "app": {"id": APP}, **body})
            self._written()
            return httpx.Response(201, json=self.checks[-1])
        if match := re.fullmatch(r"/check-runs/(\d+)", path):
            check = next(item for item in self.checks if item["id"] == int(match[1]))
            check.update(json.loads(request.content))
            self._written()
            return httpx.Response(200, json=check)
        if re.fullmatch(r"/actions/jobs/\d+/rerun", path):
            return self.rerun_response
        raise AssertionError(f"Unexpected request {method} {path}")

    def _written(self) -> None:
        if self.on_check_write:
            hook, self.on_check_write = self.on_check_write, None
            hook()

    @property
    def reruns(self) -> list[str]:
        return [path for _, path in self.writes if "rerun" in path]


class Store:
    """The delivery columns and their two database functions, in memory."""

    def __init__(self) -> None:
        self.review = {
            "id": "review",
            "workspace_id": "ws",
            "repository_id": "repo",
            "pr_number": 7,
            "scan_run_id": "scan",
            "decision": "safe",
            "revision": 1,
            "superseded_at": None,
            "github_state": "pending",
        }
        self.scan = {
            "id": "scan",
            "head_sha": HEAD,
            "provider_run_id": 99,
            "run_attempt": 1,
            "workflow_path": PATH,
            "started_at": stamp(99, 1),
            "authority": "trusted",
            "status": "completed",
            "is_current_trusted": True,
            "verdict": "review",
        }
        self.claim = None
        self.imported: dict[tuple[int, int], dict] = {}  # other attempts Zentra has stored

    def claim_delivery(self, _admin, review_id, claim):
        if self.review["github_state"] != "pending" or self.claim not in (None, claim):
            return None
        self.claim = claim
        return dict(self.review)

    def get_attempt_result(self, _admin, _workspace, _repository, run_id, attempt):
        return self.imported.get((run_id, attempt))

    def finish_delivery(self, _admin, review, claim, outcome):
        if (review["revision"], review["scan_run_id"]) != (
            self.review["revision"],
            self.review["scan_run_id"],
        ):
            return False
        self.review.update(
            github_state=outcome.state,
            github_code=outcome.code,
            github_reason=outcome.reason,
            github_url=outcome.url,
        )
        self.claim = None
        return True

    def decide(self, decision):
        self.review.update(
            decision=decision, revision=self.review["revision"] + 1, github_state="pending"
        )


@pytest.fixture
def world(monkeypatch):
    github, store = FakeGitHub(), Store()
    app = GitHubApp(
        Settings(github_app_id=str(APP), github_app_slug="zentra"),
        http=httpx.Client(transport=httpx.MockTransport(github)),
    )
    app.app_jwt = lambda: "jwt"
    monkeypatch.setattr(delivery, "get_github_app", lambda: app)
    monkeypatch.setattr(delivery, "get_admin_client", lambda: None)
    monkeypatch.setattr(delivery.repository, "claim_delivery", store.claim_delivery)
    monkeypatch.setattr(delivery.repository, "finish_delivery", store.finish_delivery)
    monkeypatch.setattr(delivery.repository, "get_delivery_scan", lambda *_: store.scan)
    monkeypatch.setattr(
        delivery.repository, "get_attempt_result", store.get_attempt_result, raising=False
    )
    monkeypatch.setattr(delivery.integrations, "get_repository_row", lambda *_: REPO)
    monkeypatch.setattr(
        delivery.integrations,
        "get_connection_row",
        lambda *_: {"installation_id": 1, "status": "active"},
    )
    sleeps = []

    def sleep(seconds):
        sleeps.append(seconds)
        for job in github.jobs:
            job["status"] = "completed"

    monkeypatch.setattr(delivery, "sleep", sleep)
    return github, store


def _send(store):
    delivery.deliver("review")
    return store.review["github_state"], store.review.get("github_code")


def test_approval_writes_the_check_then_re_runs_only_the_decision_job(world):
    github, store = world
    assert _send(store) == ("sent", None)
    [check] = github.checks
    assert (check["name"], check["head_sha"], check["conclusion"], check["status"]) == (
        "Zentra security review",
        HEAD,
        "success",
        "completed",
    )
    assert check["external_id"] == "zentra:pr:7:scan:99.1"
    # The scan job (500) costs paid intent calls: no decision may ever run it again.
    assert github.writes == [("POST", "/check-runs"), ("POST", "/actions/jobs/501/rerun")]
    assert github.denied == []
    reads = {"actions": "read", "checks": "read", "contents": "read", "pull_requests": "read"}
    assert github.token_requests == [
        {"repository_ids": [45], "permissions": reads},
        # The token that can write stays this narrow: the reads use the read-only one.
        {"repository_ids": [45], "permissions": {"checks": "write", "actions": "write"}},
    ]


def test_sending_again_updates_the_same_check_and_re_runs_nothing_that_is_green(world):
    github, store = world
    _send(store)
    github.jobs[1]["conclusion"] = "success"
    store.review["github_state"] = "pending"
    github.writes.clear()
    assert _send(store) == ("sent", None)
    assert len(github.checks) == 1
    assert github.writes == [("PATCH", "/check-runs/900")]


def test_risky_after_approval_fails_the_check_and_re_runs_the_green_job(world):
    github, store = world
    _send(store)
    github.jobs[1]["conclusion"] = "success"
    store.decide("risky")
    github.writes.clear()
    assert _send(store) == ("sent", None)
    assert [check["conclusion"] for check in github.checks] == ["failure"]
    assert github.writes == [("PATCH", "/check-runs/900"), ("POST", "/actions/jobs/501/rerun")]


def test_risky_on_a_red_job_re_runs_nothing(world):
    github, store = world
    store.review["decision"] = "risky"
    assert _send(store) == ("sent", None)
    assert github.reruns == []


@pytest.mark.parametrize(
    ("change", "code"),
    [
        (lambda g, s: g.pull.update(head={"sha": "d" * 40}), "head_changed"),
        (lambda g, s: g.pull.update(state="closed"), "pr_closed"),
        (lambda g, s: s.scan.update(is_current_trusted=False), "scan_replaced"),
        (lambda g, s: s.scan.update(authority="advisory"), "scan_replaced"),
        (lambda g, s: s.scan.update(verdict="block"), "scan_replaced"),
        (
            lambda g, s: setattr(g, "workflow", "jobs: {skillscan: {steps: []}}"),
            "workflow_outdated",
        ),
        (lambda g, s: setattr(g, "workflow", _workflow(app_id=1)), "workflow_outdated"),
    ],
)
def test_a_decision_that_cannot_apply_is_kept_and_skipped(world, change, code):
    github, store = world
    change(github, store)
    assert _send(store) == ("skipped", code)
    assert store.review["github_reason"]
    assert github.writes == []


@pytest.mark.parametrize("lost", ["account", "repository"])
@pytest.mark.parametrize("decision", ["safe", "risky"])
def test_a_disconnect_while_sending_writes_nothing_to_github(world, monkeypatch, decision, lost):
    github, store = world
    store.review["decision"] = decision
    # Connected when the send starts, gone by the time it is ready to write.
    repos = iter([REPO])
    gone = dict(REPO, connection_id=None) if lost == "repository" else REPO
    connections = iter([{"installation_id": 1, "status": "active"}])

    def connection_row(_admin, connection_id, _workspace_id):
        return next(connections, None) if connection_id else None

    monkeypatch.setattr(delivery.integrations, "get_repository_row", lambda *_: next(repos, gone))
    monkeypatch.setattr(delivery.integrations, "get_connection_row", connection_row)

    assert _send(store) == ("failed", "not_connected")
    assert github.writes == []


@pytest.mark.parametrize(("app_has_it", "who"), [(False, "platform owner"), (True, "octo")])
def test_a_missing_actions_permission_says_who_must_do_what(world, app_has_it, who):
    github, store = world
    github.permissions["actions"] = "read"
    if not app_has_it:
        github.app_permissions["actions"] = "read"
    assert _send(store) == ("failed", "permission_missing")
    assert who in store.review["github_reason"]
    assert "Actions" in store.review["github_reason"]
    assert store.review["github_url"].startswith("https://github.com/")
    # The check still records the decision, so a manual re-run on GitHub works.
    assert [check["conclusion"] for check in github.checks] == ["success"]
    assert github.reruns == []


@pytest.mark.parametrize(
    ("status", "message", "code"),
    [
        (
            403,
            "Unable to re-run this workflow run because it was created over a month ago",
            "run_too_old",
        ),
        (403, "This workflow is already running", "run_in_progress"),
        (403, "Resource not accessible by integration", "permission_missing"),
        (403, "This workflow run has been re-run the maximum number of times", "rerun_limit"),
        (422, "Something else", "github_refused"),
    ],
)
def test_a_refused_re_run_is_explained_and_can_be_retried(world, status, message, code):
    github, store = world
    github.rerun_response = httpx.Response(status, json={"message": message})
    assert _send(store) == ("failed", code)
    github.rerun_response = httpx.Response(201, json={})
    store.review["github_state"] = "pending"
    assert _send(store) == ("sent", None)
    assert len(github.checks) == 1


def test_a_github_outage_keeps_the_decision_for_a_retry(world):
    github, store = world
    github.down = True
    assert _send(store) == ("failed", "github_unavailable")
    assert store.review["decision"] == "safe"
    github.down = False
    store.review["github_state"] = "pending"
    assert _send(store) == ("sent", None)


def test_a_running_decision_job_is_waited_for(world):
    github, store = world
    github.jobs[1].update(status="in_progress", conclusion=None)
    assert _send(store) == ("sent", None)
    assert github.reruns == ["/actions/jobs/501/rerun"]


def test_a_run_that_has_not_reached_the_decision_job_will_read_the_check(world):
    github, store = world
    github.jobs, github.run_status = [github.jobs[0]], "in_progress"
    assert _send(store) == ("sent", None)
    assert github.reruns == []


def test_a_decision_changed_while_sending_ends_with_the_latest_on_github(world):
    github, store = world

    def change_of_mind():
        store.decide("risky")
        delivery.deliver("review")  # the second sender finds the claim taken
        assert [check["conclusion"] for check in github.checks] == ["success"]

    github.on_check_write = change_of_mind
    assert _send(store) == ("sent", None)
    assert [check["conclusion"] for check in github.checks] == ["failure"]
    assert store.review["revision"] == 2


def test_a_decision_that_is_not_pending_sends_nothing(world):
    github, store = world
    store.review["github_state"] = "sent"
    delivery.deliver("review")
    assert github.writes == [] and github.token_requests == []


def test_a_decision_only_re_run_does_not_send_again(world, monkeypatch):
    """Re-send -> decision re-run -> import -> re-send would otherwise go round for ever."""
    from unittest.mock import Mock

    from policydesk_api.services import github_webhooks

    sent = Mock()
    monkeypatch.setattr(github_webhooks.scan_checks, "deliver_pending", sent)
    monkeypatch.setattr(github_webhooks, "_scan_target", lambda *_: ({}, {"id": "repo"}))
    monkeypatch.setattr(github_webhooks.scan_import, "github_scans", lambda *_: None)
    monkeypatch.setattr(github_webhooks.scan_import, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(github_webhooks.scanner_status, "refresh_detection", lambda *_, **__: {})
    monkeypatch.setattr(github_webhooks.scan_import, "import_run", lambda *_, **__: None)
    run = {"status": "completed", "path": PATH}
    assert github_webhooks._handle_workflow_run(None, {"workflow_run": run}) == "ignored"
    sent.assert_not_called()


MERGEABLE = (
    "Unless this repository requires the Zentra security review check, "
    "the pull request can still be merged."
)


@pytest.mark.parametrize("actions", ["write", "read"])
def test_an_approval_that_cannot_be_taken_back_says_the_pull_request_can_be_merged(world, actions):
    github, store = world
    _send(store)
    github.jobs[1]["conclusion"] = "success"
    store.decide("risky")
    github.permissions["actions"] = actions
    github.rerun_response = httpx.Response(403, json={"message": "created over a month ago"})
    assert _send(store)[0] == "failed"
    assert store.review["github_reason"].endswith(MERGEABLE)


def test_a_refused_approval_does_not_say_the_pull_request_can_be_merged(world):
    github, store = world
    github.rerun_response = httpx.Response(403, json={"message": "created over a month ago"})
    assert _send(store) == ("failed", "run_too_old")
    assert MERGEABLE not in store.review["github_reason"]


@pytest.mark.parametrize(
    "change",
    [
        lambda g: g.pull.update(base={"ref": "release"}),  # retargeted after the scan
        lambda g: g.notices.clear(),
        lambda g: g.notices.append({"title": "zentra-base-ref", "message": "release"}),
    ],
)
def test_an_approval_needs_the_base_branch_the_scan_compared_against(world, change):
    github, store = world
    change(github)
    assert _send(store) == ("skipped", "base_changed")
    assert github.writes == []
    # A re-run replays the original event, old base included: only a push scans the new one.
    assert "target branch changed" in store.review["github_reason"]
    assert "Push a commit" in store.review["github_reason"]
    assert "re-running the workflow is not enough" in store.review["github_reason"]


def test_a_risky_decision_is_published_whatever_the_base_branch(world):
    github, store = world
    github.pull["base"] = {"ref": "release"}
    store.review["decision"] = "risky"
    assert _send(store) == ("sent", None)
    assert [check["conclusion"] for check in github.checks] == ["failure"]


def test_an_untouched_target_branch_needs_no_comparison(world):
    github, store = world
    assert _send(store) == ("sent", None)
    assert github.compared == []


def test_a_target_branch_that_only_moved_forward_is_still_approved(world):
    github, store = world
    github.tip = "f" * 40  # normal merges since the scan
    assert _send(store) == ("sent", None)
    assert github.compared == [f"{'e' * 40}...{'f' * 40}"]
    assert [check["conclusion"] for check in github.checks] == ["success"]


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, json={"status": "diverged"}),
        httpx.Response(200, json={"status": "behind"}),
        httpx.Response(404, json={"message": "Not Found"}),  # the old commit is gone
    ],
)
def test_a_rewritten_target_branch_is_not_approved(world, answer):
    github, store = world
    github.tip, github.compare = "f" * 40, answer
    assert _send(store) == ("skipped", "base_rewritten")
    assert "target branch was rewritten" in store.review["github_reason"]
    assert "Push a commit" in store.review["github_reason"]
    assert github.writes == []


def test_a_scan_that_did_not_record_the_target_commit_is_not_approved(world):
    github, store = world
    github.notices.pop()
    assert _send(store) == ("skipped", "base_rewritten")
    assert github.writes == []


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(500, json={"message": "Server Error"}),
        httpx.Response(503, json={"message": "Unavailable"}),
        httpx.Response(429, json={"message": "rate limit"}, headers={"retry-after": "60"}),
        httpx.Response(422, json={"message": "Validation Failed"}),
        httpx.Response(200, json={}),
        httpx.ReadTimeout("timed out"),
    ],
)
def test_a_comparison_without_an_answer_is_retried_and_approves_nothing(world, answer):
    github, store = world
    github.tip, github.compare = "f" * 40, answer
    assert _send(store) == ("failed", "github_unavailable")
    assert store.review["github_reason"] == "GitHub could not be reached."
    assert github.writes == []


def test_an_approval_already_published_is_taken_back_after_a_retarget(world):
    github, store = world
    _send(store)
    github.pull["base"] = {"ref": "release"}
    store.review["github_state"] = "pending"
    assert _send(store) == ("skipped", "base_changed")
    (check,) = github.checks
    assert check["conclusion"] == "failure"


# A newer scan of the same commit, which Zentra may not have read after a gap in the connection.


def newer_run(github, run_id=100, attempt=1) -> None:
    github.runs = [scanner_run(99), scanner_run(run_id, attempt)]
    github.attempts[(run_id, attempt)] = [ran(run_id, attempt)]


def rerun_of_the_scan(github) -> None:
    github.runs = [scanner_run(99, 2)]
    github.attempts[(99, 2)] = [ran(99, 2)]


def queued_rerun(github) -> None:
    github.runs = [scanner_run(99, 2)]
    github.attempts[(99, 2)] = [ran(99, 2, status="queued", conclusion=None, started_at=None)]


def run_without_jobs_yet(github) -> None:
    github.runs = [scanner_run(100)]
    github.attempts[(100, 1)] = []


def older_run_scanned_again(github) -> None:
    again = {"run_started_at": "2026-12-24T23:00:00Z"}
    github.runs = [scanner_run(99), scanner_run(50, 2, **again)]
    github.attempts[(50, 2)] = [ran(50, 2, started_at=again["run_started_at"])]


@pytest.mark.parametrize(
    "change",
    [newer_run, rerun_of_the_scan, queued_rerun, run_without_jobs_yet, older_run_scanned_again],
)
def test_an_approval_is_not_sent_past_a_newer_scan_zentra_has_not_read(world, change):
    github, store = world
    change(github)

    assert _send(store) == ("failed", "newer_scan")
    assert github.writes == []


@pytest.mark.parametrize(
    "stored",
    [
        {"status": "pending", "verdict": None},
        # Not trusted, so the database keeps the older scan: it still must not be approved past.
        {"status": "completed", "verdict": "block"},
        {"status": "completed", "verdict": "error"},
    ],
)
def test_a_newer_scan_that_did_not_pass_holds_the_approval_back(world, stored):
    github, store = world
    newer_run(github)
    store.imported[(100, 1)] = stored

    assert _send(store) == ("failed", "newer_scan")
    assert github.writes == []


@pytest.mark.parametrize("verdict", ["allow", "nothing_to_scan", "review"])
def test_a_newer_scan_zentra_read_that_did_not_block_changes_nothing(world, verdict):
    github, store = world
    newer_run(github)
    store.imported[(100, 1)] = {"status": "completed", "verdict": verdict}

    assert _send(store) == ("sent", None)


def decision_job_re_run(github) -> None:
    """What sending a decision does itself: a new attempt that carries the scan job over."""
    github.runs = [scanner_run(99, 2)]
    carried = ran(99, 1) | {"run_attempt": 2}
    decision = ran(99, 2, id=501, name="decision")
    github.attempts[(99, 2)] = [carried, decision]


def older_runs_decision_re_run(github) -> None:
    again = {"run_started_at": "2026-12-24T23:00:00Z"}
    github.runs = [scanner_run(99), scanner_run(50, 2, **again)]
    github.attempts[(50, 2)] = [
        ran(50, 1) | {"run_attempt": 2},
        ran(50, 2, id=501, name="decision", started_at=again["run_started_at"]),
    ]


def other_runs(github) -> None:
    """None of these can be a trusted scan of this commit that came after."""
    github.runs = [
        scanner_run(50),
        scanner_run(99),
        scanner_run(100, path=".github/workflows/tests.yml"),
        scanner_run(101, event="push"),
        scanner_run(102, head_repository={"id": 46}),
        scanner_run(103, head_repository=None),
    ]


@pytest.mark.parametrize("change", [decision_job_re_run, older_runs_decision_re_run, other_runs])
def test_runs_that_did_not_scan_again_do_not_hold_the_approval_back(world, change):
    github, store = world
    change(github)

    assert _send(store) == ("sent", None)


def test_a_scan_is_found_behind_a_later_decision_re_run(world):
    github, store = world
    decision_job_re_run(github)
    github.runs = [scanner_run(99, 3)]
    github.attempts[(99, 3)] = [
        ran(99, 2) | {"run_attempt": 3},
        ran(99, 3, id=501, name="decision"),
    ]
    github.attempts[(99, 2)] = [ran(99, 2)]

    assert _send(store) == ("failed", "newer_scan")


def test_a_risky_decision_is_sent_whatever_scans_came_later(world):
    github, store = world
    store.review["decision"] = "risky"
    newer_run(github)

    assert _send(store) == ("sent", None)


def test_a_pass_already_published_is_taken_back_when_a_newer_scan_appears(world):
    github, store = world
    assert _send(store) == ("sent", None)
    newer_run(github)
    store.review["github_state"] = "pending"

    assert _send(store) == ("failed", "newer_scan")
    assert [check["conclusion"] for check in github.checks] == ["failure"]


def test_when_github_cannot_list_the_runs_nothing_is_approved_and_it_is_retried(world):
    github, store = world
    github.runs_error = httpx.Response(502, json={"message": "Bad gateway"})

    assert _send(store) == ("failed", "github_unavailable")
    assert github.writes == []


def gone_while_reading(monkeypatch) -> None:
    """Connected when the send starts, gone by the time it is ready to write."""
    repos = iter([REPO])
    gone = dict(REPO, connection_id=None)
    monkeypatch.setattr(delivery.integrations, "get_repository_row", lambda *_: next(repos, gone))
    monkeypatch.setattr(
        delivery.integrations,
        "get_connection_row",
        lambda _admin, connection_id, _workspace: (
            {"installation_id": 1, "status": "active"} if connection_id else None
        ),
    )


def test_a_disconnect_while_sending_does_not_take_a_pass_back(world, monkeypatch):
    github, store = world
    assert _send(store) == ("sent", None)
    github.pull["base"]["ref"] = "release"  # the pass would now be taken back
    store.review["github_state"] = "pending"
    github.writes.clear()
    gone_while_reading(monkeypatch)

    assert _send(store) == ("failed", "not_connected")
    assert github.writes == []


def test_a_scan_replaced_while_sending_is_not_approved(world, monkeypatch):
    github, store = world
    scans = iter([store.scan])
    replaced = dict(store.scan, is_current_trusted=False)
    monkeypatch.setattr(delivery.repository, "get_delivery_scan", lambda *_: next(scans, replaced))

    assert _send(store) == ("skipped", "scan_replaced")
    assert github.writes == []
