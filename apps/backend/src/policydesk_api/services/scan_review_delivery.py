"""Send a recorded review decision to GitHub.

The decision is already stored; nothing here can lose or block it. One sender at a time per review
(a database claim) writes the "Zentra security review" check run for the scan's commit and re-runs only
the workflow's decision job. The scan job is never re-run: it costs paid intent analysis calls.
If the decision changes while it is being sent, the same sender sends the newer one.
"""

import logging
import re
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from time import sleep
from uuid import uuid4

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubApp,
    GitHubError,
    GitHubNotFound,
    get_github_app,
)
from policydesk_api.integrations.github_reviews import GitHubReviews, review_client
from policydesk_api.integrations.workflow_yaml import load_workflow
from policydesk_api.repositories import repository_integrations as integrations
from policydesk_api.repositories import scan_reviews as repository
from policydesk_api.services.scan_import import newer_scan_attempts
from policydesk_api.services.scanner_configuration import file_content
from policydesk_api.services.scanner_setup_files import (
    BASE_NOTICE,
    BASE_SHA_NOTICE,
    DECISION_JOB,
    REVIEW_CHECK_NAME,
    SCAN_JOB,
    gate_app_id,
    review_check_name,
    review_external_id,
)

logger = logging.getLogger("policydesk.api.scan_review_delivery")

MAX_ROUNDS = 5  # decisions changed while sending
JOB_WAIT_SECONDS = 3
JOB_WAITS = 20
QUEUED = ("queued", "waiting", "pending", "requested")
NOT_BLOCKING = ("allow", "nothing_to_scan", "review")


@dataclass(frozen=True)
class Outcome:
    state: str
    code: str | None = None
    reason: str | None = None
    url: str | None = None


def _skipped(code: str, reason: str) -> Outcome:
    return Outcome("skipped", code, reason)


def _failed(code: str, reason: str, url: str | None = None) -> Outcome:
    return Outcome("failed", code, reason, url)


SENT = Outcome("sent")
BASE_UNKNOWN = _failed("github_unavailable", "GitHub could not be reached.")
BASE_REWRITTEN = _skipped(
    "base_rewritten",
    "The pull request\u2019s target branch was rewritten since this scan, or the scan did not record "
    "it, so it needs a new scan. Push a commit to the pull request.",
)
BASE_CHANGED = _skipped(
    "base_changed",
    "The pull request\u2019s target branch changed since this scan, so it needs a new scan. "
    "Push a commit to the pull request: re-running the workflow is not enough.",
)
SCAN_REPLACED = _skipped("scan_replaced", "A newer scan replaced the one this decision is for.")
WORKFLOW_OUTDATED = _skipped(
    "workflow_outdated",
    "This repository's scanner workflow does not read Zentra's decision, so its check stays red. "
    "Update the scanner workflow.",
)
NOT_CONNECTED = _failed("not_connected", "Reconnect GitHub for this repository, then try again.")
NEWER_SCAN = _failed(
    "newer_scan",
    "GitHub has a newer scan of this commit that did not pass, or that Zentra has not read yet, so "
    "no approval was sent. Try again when that scan is in.",
)


def deliver(review_id: str) -> None:
    """Send the review's pending decision. Safe to call at any time and from several places."""
    admin = get_admin_client()
    claim = str(uuid4())
    try:
        for _ in range(MAX_ROUNDS):
            review = repository.claim_delivery(admin, review_id, claim)
            if review is None:
                return
            try:
                outcome = _send(admin, review)
            except GitHubError as error:
                outcome = _failed("github_unavailable", str(error))
            except Exception:
                logger.exception("Sending a review decision failed review_id=%s", review_id)
                outcome = _failed("unexpected", "Something went wrong while updating GitHub.")
            if repository.finish_delivery(admin, review, claim, outcome):
                return
    except Exception:
        # The row stays pending: "Try again" and the nightly reconciliation send it later.
        logger.exception("Review delivery could not be recorded review_id=%s", review_id)


def deliver_pending(repository_id: str) -> None:
    """Decisions waiting to be sent, for example carried over to a new scan of the same content."""
    try:
        pending = repository.pending_deliveries(get_admin_client(), repository_id)
    except Exception:
        logger.exception(
            "Pending review decisions could not be read repository_id=%s", repository_id
        )
        return
    for review_id in pending:
        deliver(review_id)


def _send(admin, review: dict) -> Outcome:
    scan = repository.get_delivery_scan(admin, review["workspace_id"], review["scan_run_id"])
    if (
        not scan
        or review["superseded_at"]
        or not scan["is_current_trusted"]
        or (scan["authority"], scan["status"], scan["verdict"])
        != ("trusted", "completed", "review")
    ):
        return SCAN_REPLACED
    repo = integrations.get_repository_row(admin, review["repository_id"], review["workspace_id"])
    connection = (
        integrations.get_connection_row(admin, repo["connection_id"], review["workspace_id"])
        if repo and repo["is_linked"]
        else None
    )
    if not integrations.is_connection_usable(connection):
        return NOT_CONNECTED

    app = get_github_app()
    installation = app.get_installation(connection["installation_id"])
    if installation.permissions.get("checks") != "write":
        return permission_missing(app, installation, "checks", "Checks")
    may_rerun = installation.permissions.get("actions") == "write"
    # Reads use the scanner's read-only token, so the token that can write needs no more than that.
    reads = app.scanner_installation_token(installation.id, repo["provider_repository_id"])
    reader = review_client(app, reads, repo["owner"], repo["name"])
    token = app.review_installation_token(
        installation.id, repo["provider_repository_id"], rerun=may_rerun
    )
    github = review_client(app, token, repo["owner"], repo["name"])

    number, head = review["pr_number"], scan["head_sha"]
    pull = reader.pull_request(number)
    if pull.get("state") != "open":
        return _skipped("pr_closed", "The pull request is closed.")
    if (pull.get("head") or {}).get("sha") != head:
        return _skipped(
            "head_changed", "A newer commit was pushed. It needs its own scan and decision."
        )
    app_id = int(app.settings.github_app_id)
    if gate_of(reader, scan["workflow_path"], head) != app_id:
        return WORKFLOW_OUTDATED

    safe = review["decision"] == "safe"
    base = (pull.get("base") or {}).get("ref")
    name = review_check_name(base, reader.default_branch(repo["provider_repository_id"]))
    problem = None
    if safe:
        problem = base_problem(reader, scan, base) or newer_scan(admin, reader, repo, scan)
    # The reads above take a while: a disconnect during them must not be followed by a write.
    if not still_connected(admin, repo):
        return NOT_CONNECTED
    latest = repository.get_delivery_scan(admin, review["workspace_id"], review["scan_run_id"])
    if not latest or not latest["is_current_trusted"]:
        return SCAN_REPLACED  # a newer scan was imported meanwhile
    if problem:
        if problem.state == "skipped" or problem is NEWER_SCAN:
            # Approved before this: that pass must not outlive what it was based on.
            names = {name, REVIEW_CHECK_NAME}
            take_back(github, app_id, number, scan, names, problem.reason)
        return problem
    _write_check(github, app_id, number, scan, safe, name)
    run_id = scan["provider_run_id"]
    outcome = (
        _rerun_decision(github, app, installation, run_id, safe)
        if may_rerun
        else permission_missing(app, installation, "actions", "Actions")
    )
    if not safe and outcome.state == "failed":
        # An earlier approval may still hold the required job green: the failed check does not.
        job = _decision_job(reader, run_id)
        if job and job.get("conclusion") == "success":
            reason = (
                f"{outcome.reason} Unless this repository requires the Zentra security review "
                "check, the pull request can still be merged."
            )
            outcome = replace(outcome, reason=reason)
    return outcome


def still_connected(admin, repo: dict) -> bool:
    """Read again right before writing to GitHub."""
    current = integrations.get_repository_row(admin, repo["id"], repo["workspace_id"])
    return bool(current) and integrations.is_connection_usable(
        integrations.get_connection_row(admin, current["connection_id"], repo["workspace_id"])
    )


def newer_scan(admin, github: GitHubReviews, repo: dict, scan: dict) -> Outcome | None:
    """Why this scan may no longer pass: GitHub holds a later one of the commit.

    After a gap in the connection the database may not know it yet, so GitHub is asked.
    """
    for run_id, attempt in newer_scan_attempts(github, repo["provider_repository_id"], scan):
        stored = repository.get_attempt_result(
            admin, repo["workspace_id"], repo["id"], run_id, attempt
        )
        # One that was read and passed is already part of the database's judgement.
        if not stored or stored["status"] != "completed" or stored["verdict"] not in NOT_BLOCKING:
            return NEWER_SCAN
    return None


def base_problem(github: GitHubReviews, scan: dict, base: str | None) -> Outcome | None:
    """Why the target branch no longer matches the scan, or None when an approval still holds.

    The scan job says the branch and its commit, exactly once each. The branch may have moved on
    since (normal merges), but the commit must still be in its history.
    """
    jobs = github.jobs(scan["provider_run_id"], scan["run_attempt"], limit=100)
    found = [job for job in jobs if job.get("name") == SCAN_JOB]
    notes = github.annotations(found[0]["id"], 100) if len(found) == 1 else []
    said = {
        title: [note.get("message") for note in notes if note.get("title") == title]
        for title in (BASE_NOTICE, BASE_SHA_NOTICE)
    }
    if not base or said[BASE_NOTICE] != [base]:
        return BASE_CHANGED
    # An annotation is text from a run: only a full commit id may go into a GitHub URL.
    match said[BASE_SHA_NOTICE]:
        case [str(seen)] if re.fullmatch(r"[a-f0-9]{40}", seen):
            pass
        case _:
            return BASE_REWRITTEN
    tip = github.branch_head(base)
    if tip == seen:
        return None
    try:
        status = github.compare_status(seen, tip)
    except GitHubNotFound:
        return BASE_REWRITTEN  # the commit the scan saw is gone
    except GitHubError:
        return BASE_UNKNOWN
    if status in ("ahead", "identical"):
        return None
    return BASE_REWRITTEN if status in ("diverged", "behind") else BASE_UNKNOWN


def gate_of(github: GitHubReviews, path: str, head: str) -> int | None:
    blob = github.workflow(path, head)
    data = file_content(blob) if blob else None
    workflow = load_workflow(data) if data is not None else None
    return gate_app_id(workflow) if workflow else None


def publish_check(
    github: GitHubReviews,
    app_id: int,
    number: int,
    scan: dict,
    conclusion: str | None,
    title: str,
    summary: str,
    name: str,
    only_changes: bool = False,
) -> None:
    """Create or update the one check for this scan attempt. No conclusion means "still waiting"."""
    external_id = review_external_id(number, scan["provider_run_id"], scan["run_attempt"])
    existing = _own_checks(github, app_id, number, scan, name)
    latest = max(existing, key=lambda check: check["id"], default=None)
    if latest and (
        conclusion is None
        or only_changes
        and (latest.get("conclusion"), (latest.get("output") or {}).get("summary"))
        == (conclusion, summary)
    ):
        return
    body = {
        "external_id": external_id,
        "output": {"title": title, "summary": summary},
    }
    if conclusion is None:
        body["status"] = "queued"
    else:
        now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        body |= {"status": "completed", "conclusion": conclusion, "completed_at": now}
    if latest:
        github.update_check_run(latest["id"], body)
    else:
        head = scan["head_sha"]
        github.create_check_run({**body, "name": name, "head_sha": head})


def _own_checks(
    github: GitHubReviews, app_id: int, number: int, scan: dict, name: str
) -> list[dict]:
    external_id = review_external_id(number, scan["provider_run_id"], scan["run_attempt"])
    return [
        check
        for check in github.check_runs(scan["head_sha"], name, app_id)
        if check.get("external_id") == external_id
        and check.get("name") == name
        and (check.get("app") or {}).get("id") == app_id
    ]


def take_back(
    github: GitHubReviews,
    app_id: int,
    number: int,
    scan: dict,
    names: set[str],
    reason: str,
) -> None:
    """Fail any pass already published under these names: the comparison behind it no longer holds."""
    for name in sorted(names):
        published = _own_checks(github, app_id, number, scan, name)
        if any(check.get("conclusion") == "success" for check in published):
            title = "Needs a new scan"
            publish_check(github, app_id, number, scan, "failure", title, reason, name)


def _write_check(
    github: GitHubReviews, app_id: int, number: int, scan: dict, safe: bool, name: str
) -> None:
    # The reviewer's reason stays in Zentra: a check run can be public.
    title = "Approved in Zentra" if safe else "Marked risky in Zentra"
    conclusion = "success" if safe else "failure"
    summary = f"{title} for this commit."
    publish_check(github, app_id, number, scan, conclusion, title, summary, name)


def _decision_job(github: GitHubReviews, run_id: int) -> dict | None:
    return next(
        (job for job in github.latest_jobs(run_id) if job.get("name") == DECISION_JOB), None
    )


def _rerun_decision(
    github: GitHubReviews, app: GitHubApp, installation, run_id: int, safe: bool
) -> Outcome:
    job = _decision_job(github, run_id)
    # A running job may have read the old answer: wait for it, then look at what it concluded.
    for _ in range(JOB_WAITS):
        if not job or job.get("status") != "in_progress":
            break
        sleep(JOB_WAIT_SECONDS)
        job = _decision_job(github, run_id)
    if job is None:
        if github.run(run_id).get("status") != "completed":
            return SENT  # it has not started: it will read the check run when it does
        return _failed("job_missing", "The decision job was not found in the workflow run.")
    if job.get("status") in QUEUED:
        return SENT
    if job.get("status") != "completed":
        return _failed("run_in_progress", "The workflow is still running. Try again in a minute.")
    green = job.get("conclusion") == "success"
    if green == safe:
        return SENT
    status, message = github.rerun_job(job["id"])
    if status == 201:
        return SENT
    refusal = rerun_refusal(message)
    if refusal == "no_access":
        return permission_missing(app, installation, "actions", "Actions")
    if refusal == "already_running":
        return _failed("run_in_progress", "The workflow is still running. Try again in a minute.")
    if refusal == "too_old":
        return _failed(
            "run_too_old",
            "This workflow run is too old for GitHub to re-run. Push a new commit to scan again.",
        )
    if refusal == "limit":
        return _failed(
            "rerun_limit",
            "This workflow run reached GitHub's re-run limit. Push a new commit to scan again.",
        )
    return _failed("github_refused", f"GitHub did not re-run the decision job: {message[:300]}")


def rerun_refusal(message: str) -> str | None:
    """Which known reason GitHub gave for refusing to run something again."""
    lowered = message.lower()
    if "not accessible" in lowered:
        return "no_access"
    if "already running" in lowered:
        return "already_running"
    if "month" in lowered or "30 days" in lowered or "too old" in lowered:
        return "too_old"
    if "maximum" in lowered:
        return "limit"
    return "disabled" if "disabled" in lowered else None


def permission_missing(app: GitHubApp, installation, name: str, label: str) -> Outcome:
    info = app.get_app_info()
    owner = f"a GitHub owner of {installation.account_login}"
    accept = f"{owner} accepts the request on GitHub"
    if info.permissions.get(name) != "write":
        return _failed(
            "permission_missing",
            f"The GitHub App needs {label}: Read and write. The platform owner adds it in the App's "
            f"GitHub settings, then {accept}.",
            info.settings_url,
        )
    url = app.installation_settings_url(
        installation.account_login, installation.account_type, installation.id
    )
    return _failed(
        "permission_missing",
        f"The GitHub App needs {label}: Read and write on this account. "
        f"{owner[0].upper()}{owner[1:]} accepts the request on GitHub.",
        url,
    )
