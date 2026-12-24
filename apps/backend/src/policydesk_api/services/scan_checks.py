"""The Zentra App's own check on every scanned commit of an open pull request.

Repositories require this check, from this App: no workflow can create it. It passes only for a
trusted scan that allowed the change or a review a person approved, and only while the target branch
is the one the scan compared against. It is never neutral or skipped, which GitHub counts as passed.
"""

import logging
from uuid import uuid4

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import GitHubError, GitHubNotFound, get_github_app
from policydesk_api.integrations.github_reviews import review_client
from policydesk_api.repositories import repository_integrations as integrations
from policydesk_api.repositories import scan_reviews as repository
from policydesk_api.services import scan_review_delivery as delivery
from policydesk_api.services.scan_import import gate_workflow, shown_reason
from policydesk_api.services.scanner_setup_files import REVIEW_CHECK_NAME, review_check_name

logger = logging.getLogger("policydesk.api.scan_checks")
NEW_SCAN = "Needs a new scan"
DISCONNECTED = ("failed", "Reconnect GitHub for this repository.", False)

UNTRUSTED = {
    "fork": "This pull request comes from a fork, so its scan is not trusted. A maintainer has to "
    "bring the change into a branch of this repository.",
    "workflow_changed": "The scanner workflow here differs from the one on the default or target "
    "branch. Use that workflow and push a commit.",
    "workflow_only_on_branch": "The scanner workflow is not on the default branch yet. Merge it "
    "there, then push a commit.",
    "workflow_unverified_dependencies": "The scanner workflow or its policy uses something that "
    "cannot be verified. Use the generated workflow and push a commit.",
    "base_changed": "After this scan started, the target branch changed or the pull request was "
    "reopened, so it is not trusted. Push a commit to scan again.",
    "opened_after_scan": "This scan started before the pull request was opened. Push a new commit "
    "to scan again.",
    "trust_off": "Trust is turned off for this repository. Turn it on in Zentra's scanner "
    "settings, then re-run the workflow.",
}
UNFINISHED = "The security scan did not finish. Re-run the workflow or push a commit."
OUTDATED = "Update the scanner workflow from Zentra, then push a commit."
SHARED = (
    "Several pull requests share this commit, or did when the scan ran, so Zentra cannot tell "
    "which one the scan is about. A new commit solves this: push one while only one is open."
)


def deliver(scan_run_id: str) -> None:
    """Publish a queued check. Safe to call at any time and from several places."""
    admin = get_admin_client()
    claim = str(uuid4())
    try:
        for _ in range(delivery.MAX_ROUNDS):
            scan = repository.claim_check(admin, scan_run_id, claim)
            if scan is None:
                return
            resend = False
            try:
                state, reason, resend = _send(admin, scan)
            except GitHubError as error:
                state, reason = "failed", str(error)
            except Exception:
                logger.exception("Publishing a scan check failed scan_run_id=%s", scan_run_id)
                state, reason = "failed", "Something went wrong while updating GitHub."
            if repository.finish_check(admin, scan, claim, state, reason, resend):
                return
    except Exception:
        # The row stays queued: the next webhook or reconciliation publishes it.
        logger.exception("A scan check could not be recorded scan_run_id=%s", scan_run_id)


def deliver_pending(repository_id: str) -> None:
    """Every check and decision still to reach GitHub for a repository."""
    try:
        pending = repository.pending_checks(get_admin_client(), repository_id)
    except Exception:
        logger.exception("Pending scan checks could not be read repository_id=%s", repository_id)
        pending = []
    for scan_run_id in pending:
        deliver(scan_run_id)
    delivery.deliver_pending(repository_id)


def retargeted(repository_id: str, number: int) -> None:
    """The pull request's target changed, which starts no run: judge its checks again."""
    repository.requeue_checks(get_admin_client(), repository_id, number)
    deliver_pending(repository_id)


def _replaced(admin, scan: dict, current: dict | None) -> bool:
    """Another scan of this commit speaks for it."""
    if scan["authority"] == "trusted":
        return not current or not current["is_current_trusted"]
    return repository.has_trusted_scan(admin, scan)


def _send(admin, scan: dict) -> tuple[str, str | None, bool]:
    done = ("sent", None, False)
    trusted = scan["authority"] == "trusted"
    if _replaced(admin, scan, scan):
        return done
    repo = integrations.get_repository_row(admin, scan["repository_id"], scan["workspace_id"])
    connection = (
        integrations.get_connection_row(admin, repo["connection_id"], scan["workspace_id"])
        if repo and repo["is_linked"]
        else None
    )
    if not connection or connection["status"] != "active":
        return DISCONNECTED

    app = get_github_app()
    installation = connection["installation_id"]
    provider_id = repo["provider_repository_id"]
    reads = app.scanner_installation_token(installation, provider_id)
    reader = review_client(app, reads, repo["owner"], repo["name"])
    number, head = scan["pr_number"], scan["head_sha"]
    app_id = int(app.settings.github_app_id)

    def writer():
        token = app.review_installation_token(installation, provider_id, rerun=False)
        return review_client(app, token, repo["owner"], repo["name"])

    default = reader.default_branch(provider_id)
    if number is None:

        def connected() -> bool:
            return delivery.still_connected(admin, repo)

        return _shared(reader, writer, connected, scan, provider_id, default, app_id)
    pull = reader.pull_request(number)
    if pull.get("state") != "open" or (pull.get("head") or {}).get("sha") != head:
        return done
    used = _workflow(reader, scan["workflow_path"], head)
    if not used and not _workflow(reader, scan["workflow_path"], f"refs/heads/{default}"):
        return done  # the older one-job workflow has no Zentra check

    decision = None
    if trusted and scan["verdict"] == "review":
        decision = repository.check_decision(admin, scan["id"])
        if decision:
            return ("sent", None, True)
    conclusion, title, summary = _judge(reader, scan, pull, used, app_id)
    if isinstance(conclusion, delivery.Outcome):
        return ("failed", conclusion.reason, False)
    name = review_check_name((pull.get("base") or {}).get("ref"), default)
    newer = conclusion == "success" and delivery.newer_scan(admin, reader, repo, scan)
    github = writer()
    if not delivery.still_connected(admin, repo):
        return DISCONNECTED
    # A newer scan may have been imported during the reads above: its check must stay on top.
    latest = repository.get_delivery_scan(admin, scan["workspace_id"], scan["id"])
    if _replaced(admin, scan, latest):
        return done
    if newer:
        names = {name, REVIEW_CHECK_NAME}
        delivery.take_back(github, app_id, number, scan, names, newer.reason)
        return ("failed", newer.reason, False)
    delivery.publish_check(
        github, app_id, number, scan, conclusion, title, summary, name, only_changes=True
    )
    if title == NEW_SCAN and name != REVIEW_CHECK_NAME:
        delivery.take_back(github, app_id, number, scan, {REVIEW_CHECK_NAME}, summary)
    # A decision saved while the waiting check was being created must be published over it.
    if conclusion is None and repository.check_decision(admin, scan["id"]):
        return ("sent", None, True)
    return done


def _shared(reader, writer, connected, scan: dict, provider_id: int, default: str, app_id: int):
    """One run for several pull requests belongs to none: say so under each target's check."""
    head, path = scan["head_sha"], scan["workflow_path"]
    pulls = [
        pull
        for pull in reader.pull_requests_at(head)
        if pull.get("state") == "open" and (pull.get("head") or {}).get("sha") == head
    ]
    gated = _workflow(reader, path, head) or _workflow(reader, path, f"refs/heads/{default}")
    # One may have been closed since the run: the import still could not say which it belonged to.
    if pulls and gated:
        github = writer()
        if not connected():
            return DISCONNECTED
        for ref in sorted({(pull.get("base") or {}).get("ref") for pull in pulls}):
            name = review_check_name(ref, default)
            title = "Shared by several pull requests"
            delivery.publish_check(
                github, app_id, 0, scan, "failure", title, SHARED, name, only_changes=True
            )
    return ("sent", None, False)


def _workflow(github, path: str, ref: str) -> dict | None:
    """The two-job workflow (genuine or edited) at a commit, else None."""
    return gate_workflow(github.workflow(path, ref))


def _judge(github, scan: dict, pull: dict, used: dict | None, app_id: int):
    """The conclusion, title and fixed text for a scan. None as conclusion means "still waiting"."""
    if scan["authority"] != "trusted":
        reason = scan["advisory_reason"]
        if reason == "base_changed":
            # The run's own creation time: a re-run's start would be later than the opening.
            try:
                run = github.run(scan["provider_run_id"])
            except GitHubNotFound:
                run = {}  # deleted: keep the stored reason
            reason = shown_reason(reason, pull.get("created_at"), run.get("created_at"))
        summary = UNTRUSTED.get(reason, UNFINISHED)
        return "failure", "Scan not trusted", summary
    verdict = scan["verdict"]
    if verdict == "block":
        return "failure", "Blocked by the security scan", "The security scan blocked this change."
    if verdict not in ("allow", "nothing_to_scan", "review"):
        return "failure", "Scan did not finish", UNFINISHED
    if delivery.gate_of(github, scan["workflow_path"], scan["head_sha"]) != app_id:
        return "failure", "Scanner workflow out of date", OUTDATED
    if verdict == "review":
        return None, "Waiting for a security review", "A reviewer has to decide this in Zentra."
    problem = delivery.base_problem(github, scan, (pull.get("base") or {}).get("ref"))
    if problem and problem.state == "failed":
        return problem, "", ""  # no answer from GitHub: publish nothing and try again
    if problem:
        return "failure", NEW_SCAN, problem.reason
    return "success", "Security scan passed", "The security scan passed for this commit."
