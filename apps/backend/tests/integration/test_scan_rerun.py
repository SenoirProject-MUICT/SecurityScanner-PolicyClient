"""Scanning a pull request again, through the API, with the real database and a fake GitHub."""

import base64
import json
import threading
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from policydesk_api.integrations.github import get_github_app
from tests.support import audit_capture

HEAD = "c" * 40
PATH = ".github/workflows/skillscan.yml"
NAME = "Only a security admin or the owner can scan again."


def ago(**delta) -> str:
    return (datetime.now(UTC) - timedelta(**delta)).strftime("%Y-%m-%dT%H:%M:%SZ")


class Actions:
    """The part of GitHub that runs workflows, in front of the shared fake."""

    def __init__(self, github, installation) -> None:
        self.github = github
        self.installation = installation
        self.repository = installation["repositories"][0]
        self.rerun: httpx.Response | Exception = httpx.Response(201, json={})
        self.reruns = 0
        self.created_at = ago(days=1)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path, method = request.url.path, request.method
        base = f"/repos/{self.installation['login']}/skills"
        if path == f"/app/installations/{self.installation['id']}" and method == "GET":
            body = self.github._installation(self.installation)
            body["permissions"] |= {"actions": "write"}
            return httpx.Response(200, json=body)
        if path == base:
            body = {"id": self.repository["id"], "default_branch": "main"}
            return httpx.Response(200, json=body)
        if path == f"{base}/actions/runs/99/rerun":
            self.reruns += 1
            if isinstance(self.rerun, Exception):
                raise self.rerun
            return self.rerun
        if path == f"{base}/actions/runs/99":
            run = {
                "id": 99,
                "run_attempt": 1 + self.reruns,
                "status": "completed",
                "created_at": self.created_at,
                "head_sha": HEAD,
                "path": PATH,
                "workflow_id": 7,
                "repository": {"id": self.repository["id"]},
            }
            return httpx.Response(200, json=run)
        if path == f"{base}/actions/workflows/7":
            return httpx.Response(200, json={"state": "active"})
        if path == f"{base}/contents/{PATH}":
            content = base64.b64encode(b"on: pull_request\njobs: {}\n").decode()
            body = {"type": "file", "encoding": "base64", "content": content, "sha": "1" * 40}
            return httpx.Response(200, json=body)
        if path == f"{base}/issues/7/events":
            return httpx.Response(200, json=[])
        return self.github._handle(request)


@pytest.fixture
def scanned(db, person, github):
    """A workspace with a connected repository and a pull request whose scan was blocked."""
    owner, admin, reviewer = person("Alex"), person("Priya"), person("Rae")
    workspace = owner.new_workspace("Scans")
    code = owner.join_code(workspace)["code"]
    for joiner in (admin, reviewer):
        assert joiner.join(code).status_code == 200
    row = owner.membership_in(workspace, admin)["id"]
    promoted = owner.members("set-role", workspace, memberId=row, role="security_admin")
    assert promoted.status_code == 200

    installation = github.install("skills", owned=True)
    actions = Actions(github, installation)
    github.open_pull(
        installation,
        "skills",
        7,
        head={"ref": "feature", "sha": HEAD, "repo": {"id": actions.repository["id"]}},
        created_at=ago(days=5),
    )
    owner.connect(workspace, installation)
    get_github_app().http = httpx.Client(transport=httpx.MockTransport(actions))
    [request] = owner.get("/review-requests", workspace).json()
    [repo] = db.select("repositories", id=request["repositoryId"])

    def scan(attempt: int, verdict: str, run_id: int = 99, **fields):
        response = db.rpc(
            "store_scan_attempt",
            {
                "p_connection_id": repo["connection_id"],
                "p_files": [],
                "p_findings": [],
                "p_run": {
                    "workspace_id": workspace,
                    "repository_id": repo["id"],
                    "provider_run_id": run_id,
                    "run_attempt": attempt,
                    "pr_number": 7,
                    "head_sha": HEAD,
                    "event_name": "pull_request",
                    "workflow_path": PATH,
                    "source": "webhook",
                    "authority": "trusted",
                    "status": "completed",
                    "verdict": verdict,
                    "content_hash": "a" * 64,
                    "policy_version": "1",
                    "severity_counts": {},
                    "category_counts": {},
                    "completed_at": datetime.now(UTC).isoformat(),
                    **fields,
                },
            },
        )
        assert response.is_success, response.text

    scan(1, "block")
    path = f"/review-requests/{request['id']}"
    return {
        "workspace": workspace,
        "owner": owner,
        "admin": admin,
        "reviewer": reviewer,
        "request": request["id"],
        "press": lambda who: who.post(f"{path}/scan-again", workspace, json={"headSha": HEAD}),
        "scans": lambda who: who.get(f"{path}/scans", workspace).json(),
        "scan": scan,
        "github": actions,
    }


def entries(scanned) -> list[dict]:
    rows = [
        row
        for row in audit_capture.entries(scanned["workspace"])
        if row["action"] == "scanner.rerun_requested"
    ]
    return sorted(rows, key=lambda row: row["id"])


def test_who_may_scan_again(person, scanned):
    stranger = person("Stranger")
    assert scanned["press"](scanned["reviewer"]).json()["detail"] == NAME
    assert scanned["press"](stranger).status_code == 403
    other = person("Other")
    elsewhere = other.new_workspace("Elsewhere")
    # Another workspace's owner, naming their own workspace, finds nothing there.
    response = other.post(
        f"/review-requests/{scanned['request']}/scan-again", elsewhere, json={"headSha": HEAD}
    )
    assert response.status_code == 404
    assert scanned["github"].reruns == 0

    admin, owner = scanned["admin"], scanned["owner"]
    row = owner.membership_in(scanned["workspace"], admin)["id"]
    assert owner.members("remove", scanned["workspace"], memberId=row).status_code == 200
    assert scanned["press"](admin).status_code == 403
    assert scanned["github"].reruns == 0 and entries(scanned) == []


def test_a_rerun_is_recorded_and_the_next_scan_says_the_commit_was_blocked_before(scanned):
    started = scanned["press"](scanned["admin"])

    assert started.status_code == 202, started.text
    assert started.json()["startedBy"] == "Priya"
    assert started.json()["attempt"] == 2
    second = scanned["press"](scanned["owner"])
    assert (second.status_code, second.json()["code"]) == (409, "already_started")
    assert second.json()["detail"] == "Priya already started this scan."
    assert scanned["github"].reruns == 1
    first, done = entries(scanned)
    assert [first["outcome"], done["outcome"]] == ["started", "succeeded"]
    assert done["actor_name"] == "Priya"
    assert done["category"] == "scanner"
    assert done["target_id"] == scanned["request"]
    assert done["details"]["attempt"] == 2
    assert "inst-" not in json.dumps([first, done])

    # Only the server may ask who pressed, and it gets nothing else from the log.
    params = {"p_workspace_id": scanned["workspace"], "p_request_id": scanned["request"]}
    assert scanned["owner"].rest.rpc("scan_rerun_requesters", params).status_code == 403
    scanned["scan"](2, "allow")
    newest, earlier = scanned["scans"](scanned["reviewer"])

    assert (newest["run_attempt"], newest["verdict"]) == (2, "allow")
    assert (newest["blocked_before"], newest["requested_by_name"]) == (True, "Priya")
    # The earlier result stays saved and visible.
    assert (earlier["verdict"], earlier["blocked_before"]) == ("block", False)
    assert earlier["requested_by_name"] is None


def test_no_answer_leaves_the_outcome_unknown(scanned):
    scanned["github"].rerun = httpx.ReadTimeout("slow")

    response = scanned["press"](scanned["owner"])

    assert (response.status_code, response.json()["code"]) == (504, "no_answer")
    assert [row["outcome"] for row in entries(scanned)] == ["started"]


def test_a_github_refusal_is_recorded_as_failed(scanned):
    scanned["github"].rerun = httpx.Response(403, json={"message": "already running"})

    response = scanned["press"](scanned["owner"])

    assert (response.status_code, response.json()["code"]) == (409, "already_running")
    assert [row["outcome"] for row in entries(scanned)] == ["started", "failed"]


def test_an_upper_case_id_shares_the_same_limits(scanned):
    owner, workspace = scanned["owner"], scanned["workspace"]
    assert scanned["press"](owner).status_code == 202

    path = f"/review-requests/{scanned['request'].upper()}/scan-again"
    again = owner.post(path, workspace.upper(), json={"headSha": HEAD})

    assert (again.status_code, again.json().get("code")) == (409, "already_started"), again.text
    assert scanned["github"].reruns == 1


def test_an_old_run_is_refused(scanned):
    scanned["github"].created_at = ago(days=31)

    response = scanned["press"](scanned["owner"])

    assert response.json()["code"] == "run_too_old"
    assert scanned["github"].reruns == 0


def test_presses_at_the_same_moment_start_one_scan(scanned):
    answers = []
    people = [scanned["owner"], scanned["admin"]] * 2
    threads = [
        threading.Thread(target=lambda who=who: answers.append(scanned["press"](who)))
        for who in people
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(30)

    assert sorted(answer.status_code for answer in answers) == [202, 409, 409, 409]
    assert scanned["github"].reruns == 1
